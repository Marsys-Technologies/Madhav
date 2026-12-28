/**
 * Run from platform/ with PostgreSQL 15 (pgcrypto, uuid-ossp, pgvector) on PATH:
 *   TMPDIR=<private scratch directory> node_modules/.bin/tsx scripts/test-data-plane-roles.ts
 *
 * The role suite changes cluster-wide roles. Always create a new cluster with
 * no TCP listener. Never accept a caller-supplied database connection.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Client } from 'pg'
import { L1_ACTIVE_TABLES, L2_ACTIVE_TABLES } from './data-plane-ownership-preflight'
import { TRACKER_DDL, TRACKER_IDENTITY_DDL } from './migrate'

const root = resolve(__dirname, '..')
const sources = [
  '001_baseline', '002_ganita_divisionals', '240_ga_yoga', '251_ga_condition_composite',
  '267_ga_transit_anchors', '279_ga_medical', '286_ga_vastu_planet_direction_map',
  '289_ga_prashna_lagna', '290_ga_prashna_judgment', '325_l2_bodha_enriched_schema',
  '435_ga_vichara', '445_bodha_mechanisms', '897_nirmana_l2_bodha_grounding_matches_schema',
].map(name => 'migrations/' + name).concat([
  '167_asset_registry', '171_build_runs', '204_chart_facts', '206_ga3_supporting_tables',
  '221_create_tajik_varsha', '388_brahma_ghatana_ontology', '391_bodha_pratijna',
  '392_bodha_triangulation', '410_ga_structural_category_ownership', '598_nirmana_output_digest_specs',
].map(name => 'supabase/migrations/' + name))

// Use only named CREATE TABLE statements from the legacy migrations. Never
// import seed rows, replay unrelated upgrades or synthesize protected markers.
function legacyTables(): string {
  const required = new Set([
    'profiles', 'charts', 'chart_grants', 'asset_registry', 'build_runs', 'build_run_assets',
    'asset_output_digest_specs', 'fact_category_ownership', 'brahma_event_ontology',
    ...L1_ACTIVE_TABLES, ...L2_ACTIVE_TABLES,
  ])
  const ddl: string[] = []
  for (const file of sources) {
    const sql = readFileSync(join(root, file + '.sql'), 'utf8').replace(/--.*$/gm, '')
    for (const [statement, table] of sql.matchAll(/^CREATE TABLE (?:IF NOT EXISTS )?(?:public\.)?(\w+) \([^;]*?^\);/gmi)) {
      // 325 replaces the scorecard in 001.
      if (file.endsWith('001_baseline') && table === 'synthesis_quality_scorecard') continue
      if (required.delete(table)) ddl.push(statement)
    }
  }
  if (required.size) throw new Error('Missing legacy DDL: ' + [...required].join(', '))
  return ddl.join('\n')
}

async function run() {
  const scratch = process.env.TMPDIR
  if (!scratch || !scratch.startsWith('/') || !/^[\w./-]+$/.test(scratch)) {
    throw new Error('Set TMPDIR to an absolute scratch directory without spaces.')
  }
  if (!execFileSync('postgres', ['--version'], { encoding: 'utf8' }).includes('PostgreSQL) 15.')) {
    throw new Error('PostgreSQL 15 is required on PATH.')
  }
  const ddl = legacyTables()
  const dir = mkdtempSync(join(scratch, 'dp-'))
  const data = join(dir, 'db')
  const port = '58718'
  const database = 'dp_role_test'
  try {
    execFileSync('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
    execFileSync('pg_ctl', ['-D', data, '-l', join(dir, 'server.log'), '-w', '-o',
      `-c listen_addresses='' -k ${dir} -p ${port}`, 'start'])
    execFileSync('createdb', ['-h', dir, '-p', port, '-U', 'postgres', database])
    const url = new URL(`postgresql://postgres@localhost:${port}/${database}`)
    url.searchParams.set('host', dir)
    const client = new Client({ connectionString: url.href })
    await client.connect()
    try {
      const check = await client.query(`
        SELECT current_setting('data_directory') = $1 AND inet_server_addr() IS NULL
            AND current_setting('server_version_num')::int / 10000 = 15 AS isolated
      `, [data])
      if (!check.rows[0]?.isolated) throw new Error('Expected the private PostgreSQL 15 test cluster.')
      await client.query(`
        CREATE ROLE amjis_app NOLOGIN;
        CREATE ROLE role_orchestrator NOLOGIN;
        CREATE ROLE role_web_serve NOLOGIN;
        CREATE ROLE data_plane_migrator LOGIN NOINHERIT;
        CREATE ROLE data_plane_builder LOGIN NOINHERIT;
        CREATE ROLE data_plane_verifier LOGIN NOINHERIT;
        CREATE EXTENSION vector;
        CREATE EXTENSION "uuid-ossp";
        ALTER SCHEMA public OWNER TO amjis_app;
        SET ROLE amjis_app;
        ${TRACKER_DDL}
        ${TRACKER_IDENTITY_DDL}
        ${ddl}
        ${readFileSync(join(root, 'supabase/migrations/202_asset_registry_service_support.sql'), 'utf8')}
        ${readFileSync(join(root, 'supabase/migrations/385_charts_chart_type.sql'), 'utf8')}
      `)
    } finally {
      await client.end()
    }
    execFileSync(join(root, 'node_modules/.bin/vitest'), [
      'run', 'tests/integration/data_plane_protected_roles.db.test.ts', '--reporter=verbose',
    ], { cwd: root, stdio: 'inherit', env: { ...process.env, DATA_PLANE_ROLE_TEST_DATABASE_URL: url.href } })
  } finally {
    if (existsSync(join(data, 'postmaster.pid'))) {
      execFileSync('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop'])
    }
    rmSync(dir, { recursive: true, force: true })
  }
}

run().catch(error => {
  console.error(error)
  process.exitCode = 1
})
