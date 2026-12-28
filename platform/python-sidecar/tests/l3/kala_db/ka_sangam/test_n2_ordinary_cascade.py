"""N2-ORDINARY-SANGAM-CASCADE: an ordinary (candidate-unbound) ka_sangam rebuild before any published head must not cascade served children.

The defect. SR-K9-BIND B1b refuses an unbound rebuild once a head is published. Before that, the 'legacy' partition of kala_convergence IS the served
copy, and ka_sangam's delete-then-insert (root CLAUDE.md §N.3) gives every row a new convergence_id, so the foreign keys onto kala_convergence
(kala_darshana, kala_obstruction, phala_anchors ON DELETE CASCADE; kala_bhavishya ON DELETE SET NULL; production readback
k9-fk-cascade-readback-20261022T0710Z, migrations 245 / 247 / 363 / 249) silently destroyed the served children. The actions stay CASCADE (migrations
1405 / 1406); the writer now refuses, deleting nothing, when the rows it would replace still have referencing rows (UnboundRewriteCascades).

Claims, one oracle each, each with ONE planted reversion that fails (``BOTH``; root CLAUDE.md §N.8):

  N2a an unbound rebuild with no head REFUSES, with a named reason, when served legacy rows have children in any cascaded table; the legacy rows and
      every child stay byte-identical (B.10: nothing is silently dropped; §N.3: a rebuild replaces only what nothing depends on)
  N2b an unbound rebuild with no head and legacy rows that nothing references still REPLACES them (the guard measures references, not mere presence)
  N2c planning refuses first, read-only, before any ledger or delete
"""
from datetime import date
from types import SimpleNamespace
from uuid import uuid4

import psycopg
from psycopg import sql
import pytest

from services.kala_core import writer_grain
from tests.l3.kala_db.ka_sangam.test_k9_convergence_scope import (  # noqa: F401  (world is a fixture)
    CHART, OTHER, CHILDREN, NEAR, LIFETIME, apply, build, conv, conv_ids, dump, generations, real_writer, served_world, world)
from tests.l3.kala_db.manifest.test_k9_publication_hardening import BOTH, mutated  # noqa: F401
from tests.l3.kala_db.manifest.test_publication_ops import db  # noqa: F401  (a fixture)
from tests.l3.kala_db.manifest.test_rebuild_control import ctl  # noqa: F401  (a fixture)


def patched(monkeypatch, copy):
    from pipeline.orchestrator.writers import ka_sangam
    monkeypatch.setattr(ka_sangam, 'convergence_generation', copy.convergence_generation)
    monkeypatch.setattr(ka_sangam, 'refuse_unbound_cascade', copy.refuse_unbound_cascade)


def oracle_refuses_with_children(conn):
    legacy_ids = served_world(conn)
    before = dump(conn, 'legacy')
    try:
        build(conn, real_writer(), None, bind=False)
    except writer_grain.UnboundRewriteCascades as exc:
        conn.rollback()
        assert writer_grain.UNBOUND_REWRITE_CASCADES in str(exc), 'the refusal names its reason'
        assert dump(conn, 'legacy') == before, 'a refusal changed a served convergence row or a child of one'
        assert conv_ids(conn, CHART, 'legacy') == legacy_ids
        return
    raise AssertionError('an unbound rebuild cascaded into served children')


@BOTH
def test_n2a_unbound_rebuild_with_served_children_is_refused_and_changes_nothing(world, tmp_path, reverted, monkeypatch):
    apply(world)
    if not reverted:
        return oracle_refuses_with_children(world)
    # reversion: the guard is removed (the pre-N2 behaviour: delete-then-insert cascades)
    copy = mutated(writer_grain, tmp_path, "    if reach:\n        raise UnboundRewriteCascades(", "    if False:\n        raise UnboundRewriteCascades(")
    patched(monkeypatch, copy)
    with pytest.raises(AssertionError, match='cascaded into served children|changed a served'):
        oracle_refuses_with_children(world)


def oracle_replaces_unreferenced(conn):
    old = [conv(conn, generation='legacy'), conv(conn, generation='legacy', tier='lifetime', peak=LIFETIME[0]['peak_date'])]
    conn.commit()
    build(conn, real_writer(), None, bind=False)
    conn.commit()
    new = conv_ids(conn, CHART, 'legacy')
    assert len(new) == len(NEAR) + len(LIFETIME), 'a rebuild replaces the rows, never accretes them'
    assert not set(new) & set(old), 'the unreferenced old rows were replaced'
    assert generations(conn) == ['legacy']


@BOTH
def test_n2b_unbound_rebuild_still_replaces_legacy_rows_that_nothing_references(world, tmp_path, reverted, monkeypatch):
    apply(world)
    if not reverted:
        return oracle_replaces_unreferenced(world)
    # reversion: the guard refuses on the mere presence of legacy rows (a proxy, not a measurement of references)
    copy = mutated(writer_grain, tmp_path, "    reach = served_children_reach(conn, chart_id, 'legacy')\n",
                   "    reach = [('kala_convergence', 'cascade', 1)] if conn.execute(\"SELECT 1 FROM kala_convergence WHERE chart_id = %s\", (chart_id,)).fetchone() else []\n")
    patched(monkeypatch, copy)
    with pytest.raises(ValueError, match=writer_grain.UNBOUND_REWRITE_CASCADES):      # the copy raises its own class of the refusal
        oracle_replaces_unreferenced(world)


def oracle_plan_refuses(conn):
    served_world(conn)
    before = dump(conn, 'legacy')
    conn.commit()
    conn.execute('SET TRANSACTION READ ONLY')
    ctx = SimpleNamespace(db_conn=conn, build_id=None, dry_run=False, config={'chart_id': CHART})
    try:
        real_writer()().plan_substeps(ctx)
    except writer_grain.UnboundRewriteCascades as exc:
        conn.rollback()
        assert writer_grain.UNBOUND_REWRITE_CASCADES in str(exc)
        assert dump(conn, 'legacy') == before
        return
    raise AssertionError('planning did not refuse')


@BOTH
def test_n2c_planning_refuses_before_any_ledger_or_delete(world, tmp_path, reverted, monkeypatch):
    from pipeline.orchestrator.writers import ka_sangam
    apply(world)
    if not reverted:
        return oracle_plan_refuses(world)
    # reversion: plan_substeps no longer calls the guard (only the per-substep check remains)
    monkeypatch.setattr(ka_sangam, 'refuse_unbound_cascade', lambda *a, **k: None)
    # the planner goes on to load predicates, which the stand-in database does not hold: it fails there, not at the guard
    with pytest.raises(Exception) as caught:
        oracle_plan_refuses(world)
    assert not isinstance(caught.value, writer_grain.UnboundRewriteCascades), 'the planner still refused'


@pytest.mark.parametrize('table', CHILDREN)
def test_single_referencing_table_suffices_even_with_mismatched_child_chart(world, table):
    apply(world)
    parent = conv(world, generation='legacy')
    # The FK follows the parent ID. Filtering children by chart would miss this row.
    world.execute(sql.SQL('INSERT INTO {} (chart_id, convergence_id) VALUES (%s,%s)').format(sql.Identifier(table)),
                  (OTHER, parent))
    world.commit()
    before = dump(world, 'legacy')
    with pytest.raises(writer_grain.UnboundRewriteCascades, match=table):
        build(world, real_writer(), None, bind=False)
    assert dump(world, 'legacy') == before


def test_new_fk_and_set_default_are_discovered_from_catalog(world):
    apply(world)
    parent = conv(world, generation='legacy')
    world.execute('CREATE TABLE "other link" ("window" bigint REFERENCES kala_convergence ON DELETE SET DEFAULT)')
    world.execute('INSERT INTO "other link" VALUES (%s)', (parent,))
    with pytest.raises(writer_grain.UnboundRewriteCascades, match='set default 1 row.*other link'):
        build(world, real_writer(), None, bind=False)
    assert world.execute('SELECT * FROM "other link"').fetchone() == (parent,)


@pytest.mark.parametrize('table', ['kala_convergence', 'phala_anchors'])
def test_row_security_hiding_a_dependency_fails_closed(world, table):
    apply(world)
    parent = conv(world, generation='legacy')
    world.execute('INSERT INTO phala_anchors (chart_id, convergence_id) VALUES (%s, %s)', (CHART, parent))
    world.commit()
    before = dump(world, 'legacy')
    schema = sql.Identifier(world.execute('SELECT current_schema()').fetchone()[0])
    role = sql.Identifier('test_sangam_' + uuid4().hex)
    try:
        world.execute(sql.SQL('CREATE ROLE {} NOLOGIN').format(role))
        world.execute(sql.SQL('GRANT USAGE ON SCHEMA {} TO {}').format(schema, role))
        world.execute(sql.SQL('GRANT SELECT, UPDATE ON ALL TABLES IN SCHEMA {} TO {}').format(schema, role))
        world.execute(sql.SQL('ALTER TABLE {} ENABLE ROW LEVEL SECURITY').format(sql.Identifier(table)))
        world.execute(sql.SQL('SET LOCAL ROLE {}').format(role))
        assert world.execute(sql.SQL('SELECT count(*) FROM {}').format(sql.Identifier(table))).fetchone() == (0,)
        with pytest.raises(writer_grain.UnboundRewriteCascades, match='row security'):
            writer_grain.convergence_generation(world, CHART, None)
    finally:
        world.rollback()  # Includes the temporary test role and its grants.
    assert dump(world, 'legacy') == before


def test_concurrent_child_insert_cannot_slip_between_check_and_delete(world, kala_db_dsn):
    apply(world)
    parent = conv(world, generation='legacy')
    other = conv(world, chart=OTHER, generation='legacy')
    world.commit()
    schema = sql.Identifier(world.execute('SELECT current_schema()').fetchone()[0])
    writer_grain.convergence_generation(world, CHART, None)
    with psycopg.connect(kala_db_dsn) as peer:
        peer.execute(sql.SQL('SET search_path TO {}').format(schema))
        peer.execute("SET LOCAL lock_timeout = '300ms'")
        insert = 'INSERT INTO phala_anchors (chart_id, convergence_id) VALUES (%s, %s)'
        peer.execute(insert, (OTHER, other))  # An unrelated chart remains writable.
        with pytest.raises(psycopg.errors.LockNotAvailable), peer.transaction():
            peer.execute(insert, (CHART, parent))
        world.rollback()
        peer.execute(insert, (CHART, parent))  # The lock ended with the writer transaction.
    with pytest.raises(writer_grain.UnboundRewriteCascades, match='phala_anchors'):
        build(world, real_writer(), None, bind=False)


def test_concurrent_new_window_with_a_child_stays_outside_the_delete(world, kala_db_dsn, monkeypatch):
    from pipeline.orchestrator.writers import ka_sangam
    apply(world)
    old_id = conv(world, generation='legacy')
    world.commit()
    schema = sql.Identifier(world.execute('SELECT current_schema()').fetchone()[0])
    inserted = []

    def interleave(*args, **kwargs):
        result = writer_grain.convergence_generation(*args, **kwargs)
        with psycopg.connect(kala_db_dsn) as peer:
            peer.execute(sql.SQL('SET search_path TO {}').format(schema))
            peer.execute("SET LOCAL lock_timeout = '2s'")
            new_id = conv(peer, generation='legacy', peak=date(2027, 9, 13))
            peer.execute('INSERT INTO phala_anchors (chart_id, convergence_id) VALUES (%s,%s)', (CHART, new_id))
            inserted.append(new_id)
        return result

    monkeypatch.setattr(ka_sangam, 'convergence_generation', interleave)
    build(world, real_writer(), None, bind=False, lifetime=False)
    world.commit()
    remaining = conv_ids(world, CHART, 'legacy')
    assert old_id not in remaining and inserted[0] in remaining
    assert world.execute('SELECT convergence_id FROM phala_anchors').fetchall() == [(inserted[0],)]


def test_standalone_refusal_preserves_anchor_in_database(world, kala_db_dsn, monkeypatch, caplog):
    import sys
    from pipeline.orchestrator import birth_params
    apply(world)
    world.execute("ALTER TABLE phala_anchors ADD COLUMN anchor_source text DEFAULT 'convergence'")
    parent = conv(world, generation='legacy')
    world.execute('INSERT INTO phala_anchors (chart_id, convergence_id) VALUES (%s, %s)', (CHART, parent))
    schema = world.execute('SELECT current_schema()').fetchone()[0]
    world.commit()
    before = dump(world, 'legacy')
    dsn = psycopg.conninfo.make_conninfo(kala_db_dsn, options=f'-c search_path={schema}')
    monkeypatch.setenv('DATABASE_URL', dsn)
    import run_ka_sangam_prod as cli
    monkeypatch.setattr(cli, 'DB_URL', dsn)
    monkeypatch.setattr(cli, 'CHART_ID', CHART)
    monkeypatch.setattr(sys, 'argv', ['run_ka_sangam_prod.py'])
    monkeypatch.setattr(birth_params, 'fetch_birth_params', lambda *_: {
        'datetime_iso': '1980-01-01T12:00:00+00:00', 'latitude_deg': 20.0, 'longitude_deg': 85.0,
        'tz_offset_hours': 5.5})
    with pytest.raises(SystemExit) as error:
        cli.main()
    assert error.value.code == 1
    assert writer_grain.UNBOUND_REWRITE_CASCADES in caplog.text and 'phala_anchors' in caplog.text
    assert dump(world, 'legacy') == before
