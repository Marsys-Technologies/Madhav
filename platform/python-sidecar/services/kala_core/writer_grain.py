"""Writer-side candidate-grain attestation for the K9 publication path.

A writer dispatched under a build that is bound to a layer candidate attests
its own input grain under THAT candidate's generation (the contract
`services.kala_core.publication` verifies: every planned writer, exactly the
planned grain keys, state rows|zero_rows). A build with no bound candidate is
an ordinary rebuild: nothing is attested and predicate reads keep their
head-or-legacy resolution.

Planning stays read-only (ORCHESTRATOR_CONVERGENCE_CLOSE §7.1): `grain_steps`
only READS whether the grain is attested and offers a `grain:inputs` substep
when it is not; the substep's `run_substep` calls `attest_inputs`.
"""
from __future__ import annotations

import hashlib
import json
from typing import Any, Iterable, Mapping

from psycopg import sql
from psycopg.rows import dict_row, tuple_row

from pipeline.orchestrator.writers import SubStep
from services.kala_core.manifest import Candidate, attest_grain, lock_candidate_inputs
from services.kala_core.promise.candidate import building_candidate

GRAIN_STEP = 'grain:inputs'
_RESERVED = ('legacy', 'current', 'published', 'retained')


def grain_key(asset_id: str) -> str:
    return f'{asset_id}:inputs'


def _canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(',', ':'), default=str)


def _first(conn: Any, query: str, params: tuple) -> tuple | None:
    """One row as a tuple, whatever row factory the (orchestrator, dict-row) connection uses."""
    row = conn.execute(query, params).fetchone()
    if row is None:
        return None
    return tuple(row.values()) if isinstance(row, dict) else tuple(row)


def bound_candidate(conn: Any, build_id: Any, chart_id: Any) -> Candidate | None:
    """The candidate THIS build is bound to, or None for an ordinary rebuild.

    Never resolves a head or a 'current' generation: a candidate-bound build
    reads and attests only its own candidate.
    """
    if not build_id:
        return None
    row = _first(conn, 'SELECT chart_id, generation FROM kala_layer_candidate WHERE build_id = %s',
                 (str(build_id),))
    if row is None:
        return None
    if str(row[0]) != str(chart_id):
        raise ValueError('candidate is bound to another chart')
    if row[1] in _RESERVED:
        raise ValueError('mutable new candidate required')
    # expected_head_generation is the publisher's compare-and-swap pin; attestation never uses it.
    return Candidate(str(row[0]), row[1], str(build_id), None)


def predicate_generation(conn: Any, chart_id: Any, candidate: Candidate | None) -> str:
    """Generation of `kala_activation_predicates` a reader consumes.

    A candidate-bound build reads its OWN candidate generation. An ordinary
    rebuild keeps the served resolution: the published head, else 'legacy'.
    """
    if candidate is not None:
        return candidate.generation
    row = _first(conn, 'SELECT generation FROM kala_layer_head WHERE chart_id = %s', (chart_id,))
    return row[0] if row else 'legacy'


UNBOUND_REWRITE_REFUSED = 'unbound-rewrite-of-published-head'


class UnboundRewriteRefused(ValueError):
    """An ordinary (candidate-unbound) rebuild was asked to rewrite a chart that already has a published generation (SR-K9-BIND B1b)."""


def _head_generation(conn: Any, chart_id: Any) -> str | None:
    with conn.cursor() as cur:      # a cursor, not conn.execute: the legacy writers run on cursor-only connections too
        cur.execute('SELECT generation FROM kala_layer_head WHERE chart_id = %s', (chart_id,))
        row = cur.fetchone()
    return None if row is None else (row['generation'] if isinstance(row, dict) else row[0])


def refuse_unbound_rewrite(conn: Any, chart_id: Any, asset_id: str) -> None:
    """Once ANY generation is published for the chart, a build bound to no candidate may not rewrite its derived rows (SR-K9-BIND B1b).

    The published head is served data: the only write that touches it is the publish step, and a delete of its `kala_convergence` rows
    cascades into the head's own children (kala_darshana, kala_obstruction, phala_anchors; kala_bhavishya is nulled). Read-only, so a
    writer may call it while planning. The reason is named (`UNBOUND_REWRITE_REFUSED`) so a caller can tell a refusal from a fault."""
    head = _head_generation(conn, chart_id)
    if head is not None:
        raise UnboundRewriteRefused(
            f'{UNBOUND_REWRITE_REFUSED}: {asset_id} refused for chart {chart_id}: generation {head!r} is published and this build is bound to no '
            f'candidate; a rebuild goes through a candidate generation and the publish step, never in place')


UNBOUND_REWRITE_CASCADES = 'unbound-rewrite-cascades-served-children'


class UnboundRewriteCascades(UnboundRewriteRefused):
    """An ordinary rebuild, before any published head, would delete served `kala_convergence` rows that other tables still reference (N2)."""


def served_children_reach(conn: Any, chart_id: Any, generation: str) -> list[tuple[str, str, int]]:
    """(table, action, rows) of every referencing row a delete of the chart's `generation` kala_convergence rows would delete or null.

    The live foreign keys onto kala_convergence are read from ``pg_constraint`` (never a list kept here), so a table added later is covered. Unlike
    `rebuild_control.cascade_reach` (which spares a candidate's own rows) EVERY referencing row counts: the rows of the legacy partition are the served
    copy before a head exists, so each child of one is a served row."""
    with conn.cursor(row_factory=tuple_row) as cur:
        # A foreign-key action can affect rows invisible to this role. Never
        # conclude that there are no children from a policy-filtered count.
        cur.execute("SELECT 1 WHERE pg_catalog.row_security_active('kala_convergence'::regclass)")
        if cur.fetchone():
            raise UnboundRewriteCascades(f'{UNBOUND_REWRITE_CASCADES}: row security on kala_convergence')
        cur.execute("SELECT n.nspname, c.relname, k.confdeltype, k.conkey, k.confkey, child.attname, parent.attname, "
                    "       pg_catalog.row_security_active(k.conrelid) "
                    "  FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid = k.conrelid "
                    "  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace "
                    "  JOIN pg_catalog.pg_attribute child ON child.attrelid = k.conrelid AND child.attnum = k.conkey[1] "
                    "  JOIN pg_catalog.pg_attribute parent ON parent.attrelid = k.confrelid AND parent.attnum = k.confkey[1] "
                    " WHERE k.contype = 'f' AND k.confrelid = 'kala_convergence'::regclass AND k.confdeltype IN ('c', 'n', 'd') "
                    " ORDER BY n.nspname, c.relname, k.conname")
        foreign_keys = cur.fetchall()
        reach = []
        for schema, table, action, columns, referenced, column, parent, filtered in foreign_keys:
            if filtered:
                raise UnboundRewriteCascades(f'{UNBOUND_REWRITE_CASCADES}: row security on {schema}.{table}')
            if len(columns) != 1 or len(referenced) != 1:
                raise ValueError(f'{table} references kala_convergence by a composite key: refusing to judge what a delete would reach')
            cur.execute(sql.SQL('SELECT count(*) FROM {}.{} WHERE {} IN (SELECT {} FROM kala_convergence WHERE chart_id = %s AND generation = %s)').format(
                sql.Identifier(schema), sql.Identifier(table), sql.Identifier(column), sql.Identifier(parent)), (chart_id, generation))
            n = cur.fetchone()[0]
            if n:
                reach.append((table, {'c': 'cascade', 'n': 'set null', 'd': 'set default'}[action], n))
    return reach


def refuse_unbound_cascade(conn: Any, chart_id: Any, asset_id: str) -> None:
    """An ordinary (candidate-unbound) rebuild may not delete served `kala_convergence` rows that other tables still reference (N2).

    Before a head exists the 'legacy' partition IS the served copy, and `refuse_unbound_rewrite` has nothing to refuse; but the delete-then-insert
    replaces every row with a new `convergence_id`, so the foreign keys (kala_darshana, kala_obstruction, phala_anchors cascade; kala_bhavishya is
    nulled) would silently destroy the served children (migration 1405 header). The foreign-key actions stay as they are: this refuses, deleting
    nothing, so the operator clears or rebuilds the dependents on purpose (or builds a candidate). Read-only, so a writer may call it while planning."""
    reach = served_children_reach(conn, chart_id, 'legacy')
    if reach:
        raise UnboundRewriteCascades(
            f'{UNBOUND_REWRITE_CASCADES}: {asset_id} refused for chart {chart_id}: this build is bound to no candidate and rewriting the served '
            f"(legacy) kala_convergence rows would "
            + '; '.join(f'{action} {n} row(s) of {table}' for table, action, n in reach))


def served_convergence_generation(conn: Any, chart_id: Any) -> str:
    """The generation `kala_convergence_served` serves: the published head, else 'legacy' (the same rule as the view)."""
    head = _head_generation(conn, chart_id)
    return 'legacy' if head is None else head


def convergence_read_generation(conn: Any, chart_id: Any, candidate: Candidate | None) -> str:
    """Generation of `kala_convergence` a writer READS (SR-K9-BIND B1a).

    A candidate-bound build reads ONLY its own candidate's upstream rows, never the served view: otherwise its output (and, after publish, the
    head's served rows) would reference another generation's window ids, and a delete of that generation would cascade across generations. An
    ordinary build reads the served generation."""
    return candidate.generation if candidate is not None else served_convergence_generation(conn, chart_id)


def convergence_generation(conn: Any, chart_id: Any, candidate: Candidate | None, *,
                           locked_ids: list[int] | None = None) -> str:
    """Generation of `kala_convergence` a writer may WRITE and DELETE (migration 1405).

    A candidate-bound build owns exactly its candidate generation: the candidate row is read AND locked
    (`building_candidate`, as ka_yojaka does), so only a registered, still-building, unpublished candidate of THIS build
    can be written, and a publish or teardown of it waits. A build bound to no candidate may write only the 'legacy'
    partition, and only while the chart has no published generation: with a head it REFUSES (`refuse_unbound_rewrite`, SR-K9-BIND B1b).
    The table's foreign keys cascade, so a delete scoped to anything wider than this generation would
    reach the children of served rows (kala_darshana, kala_obstruction, phala_anchors, kala_bhavishya).
    """
    if candidate is None:
        refuse_unbound_rewrite(conn, chart_id, 'ka_sangam')
        # FK inserts require KEY SHARE on their parent. Lock in a stable
        # order, then count references in a separate statement so any insert
        # we waited for is visible under READ COMMITTED. Only these IDs may
        # be deleted, even if a concurrent writer inserts a new parent.
        if getattr(conn, 'autocommit', False) is True:
            raise UnboundRewriteCascades(f'{UNBOUND_REWRITE_CASCADES}: a transaction is required')
        with conn.cursor(row_factory=tuple_row) as cur:
            cur.execute("SELECT convergence_id FROM kala_convergence WHERE chart_id = %s AND generation = 'legacy' "
                        "ORDER BY convergence_id FOR UPDATE", (chart_id,))
            parents = cur.fetchall()
        refuse_unbound_cascade(conn, chart_id, 'ka_sangam')
        if locked_ids is not None:
            locked_ids[:] = [row[0] for row in parents]
        return 'legacy'
    with conn.cursor(row_factory=dict_row) as cur:
        return building_candidate(cur, candidate.chart_id, candidate.generation, candidate.build_id)['generation']


def _prior_vector(conn: Any, candidate: Candidate, key: str) -> str | None:
    row = _first(conn, 'SELECT input_vector FROM kala_layer_candidate_grain '
                       'WHERE chart_id = %s AND generation = %s AND grain_key = %s',
                 (candidate.chart_id, candidate.generation, key))
    return row[0] if row else None


def grain_steps(ctx: Any, candidate: Candidate | None, asset_id: str,
                sources: Mapping[str, Iterable[Any]]) -> list[SubStep]:
    """Read-only: the attestation substep while the candidate lacks the grain OR holds
    a different input vector (drift is then refused loudly by `attest_inputs`, never
    left as a stale attestation over recomputed output)."""
    if candidate is None or getattr(ctx, 'dry_run', False):
        return []
    prior = _prior_vector(ctx.db_conn, candidate, grain_key(asset_id))
    if prior is not None and prior == input_vector({n: list(r) for n, r in sources.items()}):
        return []
    return [SubStep(key=GRAIN_STEP, label=f'{asset_id} candidate grain attestation')]


def input_vector(sources: Mapping[str, Iterable[Any]]) -> str:
    """Order-free digest of the rows a writer consumed (empty sets are hashed, not certified)."""
    return hashlib.sha256(_canonical(
        {name: sorted(_canonical(row) for row in rows) for name, rows in sources.items()}
    ).encode()).hexdigest()


def attest_inputs(conn: Any, candidate: Candidate, asset_id: str, *,
                  sources: Mapping[str, Iterable[Any]], produced_rows: int) -> str:
    """Attest `<asset_id>:inputs` under the candidate generation; refuse input drift.

    The input vector is immutable per candidate (as for ka_yojaka): a changed
    read set needs a new candidate, never a silent overwrite.
    """
    key = grain_key(asset_id)
    sources = {name: list(rows) for name, rows in sources.items()}
    vector = input_vector(sources)
    lock_candidate_inputs(conn, candidate)
    prior = _prior_vector(conn, candidate, key)
    if prior is not None and prior != vector:
        raise ValueError(f'candidate input vector changed for {key}; new candidate required')
    with conn.cursor(row_factory=tuple_row) as cur:
        attest_grain(cur, candidate, grain_key=key,
                     result_state='rows' if produced_rows > 0 else 'zero_rows', input_vector=vector)
    return vector
