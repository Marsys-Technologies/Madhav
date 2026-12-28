"""Opt in only via a private, empty scratch cluster on a Unix socket."""
import os
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest


@pytest.mark.skipif(not os.getenv("BTR_SCRATCH_SOCKET"), reason="isolated PostgreSQL required")
def test_structural_rebuild_rollback_and_review_history(monkeypatch):
    import psycopg
    from pipeline.orchestrator.writers import ph_rectification as writer

    socket = Path(os.environ["BTR_SCRATCH_SOCKET"]).resolve()
    assert socket.is_relative_to(Path.home() / "scratch.noindex/codex/madhav")
    assert (socket / "db/postmaster.pid").is_file()
    root = Path(__file__).resolve().parents[2]
    migrations = root / "supabase/migrations"

    def sql(number):
        return next(migrations.glob(f"{number}_*.sql")).read_text()

    with psycopg.connect(host=str(socket), user="postgres", port=55372,
                         dbname="postgres", connect_timeout=3) as db:
        q = db.execute
        assert Path(q("SHOW data_directory").fetchone()[0]).resolve() == socket / "db"
        assert q("SHOW listen_addresses").fetchone() == ("",)
        assert not q("SELECT FROM pg_tables WHERE schemaname='public'").fetchall()
        q("CREATE ROLE role_orchestrator NOLOGIN")
        q("CREATE ROLE role_web_serve NOLOGIN")
        q("CREATE ROLE retrieval_census_ro NOLOGIN")
        q("ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO retrieval_census_ro")
        q("ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC")
        q("CREATE TABLE charts(id uuid PRIMARY KEY, recorded text)")
        chart, other = uuid4(), uuid4()
        q("INSERT INTO charts VALUES (%s,'original'),(%s,'second')", (chart, other))
        q(sql(335))
        q(sql(336))
        q("ALTER TABLE phala_rectification_best ADD COLUMN judgment_flags jsonb")
        q("GRANT SELECT, INSERT, UPDATE, DELETE ON phala_rectification_best, phala_rectification TO role_orchestrator")
        # Simulate a clear operator with pre-existing table permissions.
        q("GRANT SELECT, DELETE ON phala_rectification_best, phala_rectification TO role_web_serve")
        original = sql("0001").split("CREATE FUNCTION public.phala_get_rectification", 1)[1]
        q("CREATE FUNCTION public.phala_get_rectification" + original.split("\n--", 1)[0])
        q("""INSERT INTO phala_rectification_best(chart_id, native_adopted, offset_minutes,
             confidence_label) VALUES (%s,true,5,'decisive'), (%s,false,null,'unresolved')""",
          (chart, other))
        monkeypatch.setattr(writer, "resolve_birth_params", lambda *_: {
            "datetime_iso": "2001-02-03T09:50:00", "latitude_deg": 22.5,
            "longitude_deg": 75.0, "tz_offset_hours": 5.75})
        ctx = SimpleNamespace(config={"chart_id": str(chart)}, db_conn=db)
        run = writer.PhRectificationWriter().run
        with pytest.raises(psycopg.errors.UndefinedFunction), db.transaction():
            run(ctx)
        q(sql(1424))
        q(sql(1424))
        assert q("SELECT has_table_privilege('retrieval_census_ro', 'phala_rectification_review_history', 'SELECT')").fetchone() == (False,)
        assert q("SELECT has_function_privilege('retrieval_census_ro', 'phala_record_rectification_review()', 'EXECUTE')").fetchone() == (False,)
        history = "SELECT adopted, offset_minutes FROM phala_rectification_review_history ORDER BY review_id"
        assert q(history).fetchall() == [(True, 5)]
        with pytest.raises(psycopg.errors.RaiseException), db.transaction():
            q("UPDATE phala_rectification_best SET offset_minutes=10 WHERE chart_id=%s", (chart,))
        with pytest.raises(psycopg.errors.RaiseException), db.transaction():
            q("ALTER TABLE phala_rectification_best DISABLE TRIGGER phala_review_history")
            run(ctx)
        q("SET LOCAL ROLE role_orchestrator")
        with pytest.raises(psycopg.errors.InsufficientPrivilege), db.transaction():
            q(history)
        q("UPDATE phala_rectification_best SET native_adopted=false WHERE chart_id=%s", (chart,))
        q("RESET ROLE")
        assert q(history).fetchall() == [(True, 5), (False, 5)]
        q("SET LOCAL ROLE role_orchestrator")
        for _ in range(2):
            assert run(ctx).rows_inserted == 186
            assert q("SELECT count(*), count(lel_fit_score) FROM phala_rectification").fetchone() == (185, 0)
            assert q("""SELECT best_candidate_id, offset_minutes, native_adopted, confidence_low,
                        confidence_high FROM phala_rectification_best WHERE chart_id=%s""",
                     (chart,)).fetchone() == (None, None, False, None, None)
        before = q("SELECT id FROM phala_rectification_best WHERE chart_id=%s", (chart,)).fetchone()
        with monkeypatch.context() as failing:
            def fail(*args, **kwargs):
                raise ValueError("Synthetic failure")
            failing.setattr(writer, "run_rectification", fail)
            with pytest.raises(ValueError, match="Synthetic failure"), db.transaction():
                run(ctx)
        assert before == q("SELECT id FROM phala_rectification_best WHERE chart_id=%s", (chart,)).fetchone()
        q("RESET ROLE")
        result = q("SELECT phala_get_rectification(%s)", (chart,)).fetchone()[0]
        assert result["status"] == "not_estimated" and result["candidate_count"] == 185
        assert result["confidence"] is result["best_candidate_time"] is None
        # Exercise the actual web projection against the same rows.
        source = (root / "src/lib/retrieval/registry/layers/L4_phala/query_phala_calibration.ts").read_text()
        statement = source.split("export const queryRectificationCapability")[1].split("const sql = `")[1].split("`")[0]
        statement = statement.replace("${rectWhere}", "chart_id = %s").replace("$${cp}", "%s").replace("$${cp + 1}", "%s")
        for offset, size in [(0, 50), (180, 5), (185, 0)]:
            count, page = q(statement, (chart, 50, offset)).fetchone()
            assert count == "185" and len(page) == size
            assert all("lel_fit_score" not in row for row in page)
        q("SET LOCAL ROLE role_web_serve")
        with pytest.raises(psycopg.errors.InsufficientPrivilege), db.transaction():
            q(history)
        clear = (root / "src/lib/cockpit/assetClearSpec.ts").read_text()
        for table in ("phala_rectification_best", "phala_rectification"):
            prefix = "DELETE FROM " + table + " WHERE"
            stmt = prefix + clear.split(prefix, 1)[1].split("'", 1)[0]
            q(stmt.replace("$1", "%s"), (chart,) * stmt.count("$1"))
        q("RESET ROLE")
        assert q(history).fetchall() == [(True, 5), (False, 5)]
        assert q("SELECT chart_id FROM phala_rectification_best").fetchall() == [(other,)]
        assert dict(q("SELECT * FROM charts").fetchall()) == {chart: "original", other: "second"}
        assert q("SELECT phala_get_rectification(%s)->>'status'", (chart,)).fetchone() == ("unavailable",)
        db.rollback()
        assert not q("SELECT FROM pg_tables WHERE schemaname='public'").fetchall()
