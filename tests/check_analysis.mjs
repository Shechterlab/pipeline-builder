// Run with: node --test tests/
// The ATAC-seq, ChIP-seq / CUT&RUN / CUT&Tag, PRO-seq and Integrate pages (docs/data/{atacseq,chipseq,proseq,integrate}.json):
// every command against the CLI snapshots, every config key against the schema allow-list, quoting, which lines appear for which inputs,
// and (with a lab_pipelines checkout next to this repository) the config edit against the config `init` really writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { B, root, readJson, problems } from './cli_model.mjs';

const ASSAYS = ['atacseq', 'chipseq', 'proseq'];
const specs = Object.fromEntries([...ASSAYS, 'integrate'].map((a) => [a, readJson(`docs/data/${a}.json`)]));
const clis = Object.fromEntries(['rnaseq', 'atacseq', 'chipseq', 'proseq', 'proteomics', 'integrate'].map((a) => [`lab-${a}`, readJson(`docs/data/${a}_cli.json`)]));
const keys = Object.fromEntries([...ASSAYS, 'integrate'].map((a) => [a, readJson(`docs/data/${a}_config_keys.json`)]));
const cmdLines = (spec, st) => B.assemble(spec, st).blocks.flatMap((b) => b.lines.filter((l) => l.kind === 'cmd').map((l) => l.text));
const text = (spec, st) => B.render(B.assemble(spec, st).blocks);
const row = (sample, group, replicate = '', extra = {}) => ({ ...B.blankRow(), sample, group, replicate, ...extra });
const ROWS = [row('WT_REP1', 'WT', '1', { antibody: 'H3K4me3' }), row('WT_REP2', 'WT', '2', { antibody: 'H3K4me3' }), row('KO_REP1', 'KO', '1', { antibody: 'H3K4me3' }), row('KO_REP2', 'KO', '2', { antibody: 'H3K4me3' })];
const COMPS = [{ target: 'KO', reference: 'WT', id: '' }];

const lab = path.resolve(root, process.env.LAB_PIPELINES || '../lab_pipelines');
const haveLab = existsSync(path.join(lab, 'lab-ngs-core/lab_ngs_core/config.py'));
const haveYaml = spawnSync('python3', ['-c', 'import yaml']).status === 0;
const labTest = (name, fn) => test(name, { skip: !haveLab ? 'no lab_pipelines checkout next to this repository (set LAB_PIPELINES)' : (haveYaml ? false : 'PyYAML is not installed') }, fn);
const labEnv = (a) => ({ ...process.env, PYTHONPATH: [path.join(lab, 'lab-ngs-core'), path.join(lab, `lab-${a}/src`)].join(':'), LAB_PIPELINES_LAB_CONFIG: 'none', LAB_PIPELINES_SITE: 'none' });
const loadYamlText = (t) => {
  const r = spawnSync('python3', ['-c', 'import sys, json, yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))'], { input: t, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

// states that reach every select option, every checkbox both ways, both inputs, and a hostile text for every text field
function states(spec, assay) {
  const fields = B.allFields(spec), out = [];
  const hostile = (f) => (f.numeric ? (f.integer ? '7' : '0.2') : f.type === 'textarea' ? '' : `/d/it's a "path" $(id) ${f.id}`);
  const base = { project: "/p/it's a project", account: 'acc 1', partition: 'part', run_name: 'r 1', proj_name: 'my "p" $(id)', samples: ROWS, comparisons: COMPS };
  const inputs = (spec.inputs || []).map((i) => i.id).concat(spec.inputs && spec.inputs.length ? [] : ['fastq']);
  for (const input of inputs) for (const full of [false, true]) {
    const st = { input, ...(full ? base : { samples: ROWS, comparisons: COMPS }) };
    if (full) for (const f of fields) if (f.type === 'text' || f.type === 'textarea') st[f.id] = st[f.id] ?? hostile(f);
    out.push(st);
    for (const f of fields) {
      if (f.type === 'select') for (const o of f.options) { out.push({ ...st, [f.id]: o }); out.push({ ...st, spike: true, [f.id]: o }); }
      if (f.type === 'checkbox') for (const v of [true, false]) out.push({ ...st, [f.id]: v });
    }
  }
  if (assay === 'integrate') for (const l of ['rna', 'proseq', 'protein', 'atac', 'chip1', 'chip2']) out.push({ ...base, [`use_${l}`]: true, [`${l}_run`]: '/r/x', [`${l}_hours`]: '24', [`${l}_cid`]: 'A_vs_B' });
  return out;
}
const all = Object.fromEntries(Object.keys(specs).map((a) => [a, states(specs[a], a)]));

// the `key=value` / `key:=value` arguments of the python config edit
function configArgs(lines) {
  const l = lines.find((x) => x.startsWith('python3 - '));
  if (!l) return null;
  const words = B.shellWords(l.split('\n')[0].replace(/ <<'PY'$/, '')).map((w) => w.v);
  return { file: words[2], pairs: words.slice(3).map((a) => { const i = a.indexOf('='); return [a.slice(0, i).replace(/:$/, ''), a.slice(i + 1), a[i - 1] === ':']; }) };
}

for (const assay of [...ASSAYS, 'integrate']) {
  const tool = `lab-${assay}`, spec = specs[assay];

  test(`${assay}: every ${tool} command the page can write uses real subcommands and flags (${assay}_cli.json)`, () => {
    const cli = clis[tool];
    assert.equal(cli.pipeline, tool);
    assert.ok(!cli.subcommands.config, 'no `config set`: the page edits or writes the YAML');
    let n = 0;
    const seen = new Set();
    for (const st of all[assay]) for (const line of cmdLines(spec, st)) {
      if (!line.startsWith('lab-')) continue;
      n++; seen.add(line.split(' ')[1]);
      assert.deepEqual(problems(clis, line), []);
    }
    assert.ok(n > 100, `${n} commands checked`);
    const want = assay === 'integrate' ? ['check', 'init', 'report', 'run', 'status'] : ['analyze', 'check', 'init', 'report', 'status', 'tracks'];
    assert.deepEqual([...seen].sort(), want);
    // the commented "if something stops" lines name real commands too
    const stopLines = text(spec, { input: 'matrix' }).split('\n').filter((l) => /^# lab-/.test(l)).map((l) => l.slice(2));
    assert.ok(stopLines.length >= 4);
    for (const l of stopLines) assert.deepEqual(problems(clis, l), [], l);
    // the spec's own templates, flag by flag
    for (const step of spec.steps) for (const b of step.blocks) for (const l of b.lines) {
      const w = l.words || [];
      if (w[0] !== tool) continue;
      const sub = cli.subcommands[w[1]];
      assert.ok(sub, `${tool} has no ${w[1]}`);
      for (const x of w) { const flag = typeof x === 'string' ? (x.startsWith('--') ? x : null) : x.flag; if (flag) assert.ok(sub.options.some((o) => o.flags.includes(flag)), `${w[1]} ${flag}`); }
    }
    for (const s of ['next', 'resume', 'logs', 'cancel']) assert.ok(cli.subcommands[s], `${s} exists in the snapshot, so the stop lines may use it`);
  });

  test(`${assay}: valid bash for every state, no lab paths or accounts, install line, dry run stops before submit`, () => {
    for (const st of all[assay].filter((_, i) => i % 3 === 0)) {
      const t = B.toScript(spec, text(spec, st));
      assert.equal(spawnSync('bash', ['-n'], { input: t, encoding: 'utf8' }).status, 0, t);
    }
    const t = text(spec, { project: '/path/to/project' });
    assert.ok(!/\/home\/|\/data\/|\bshechter\b|SLURM_|--account/i.test(t.replace(/Shechterlab\/lab_pipelines/g, '')), 'no lab paths or accounts');
    assert.match(text(spec, { install: true }), new RegExp(`bash setup\\.sh --only ${assay}\\n`));
    const dry = cmdLines(spec, { dry_run: true, project: '/p' }).filter((l) => l.startsWith(tool));
    assert.ok(dry.at(-1).endsWith('--dry-run'));
    assert.ok(!dry.some((l) => / (status|report|tracks)( |$)/.test(l)), 'a dry run has no status, report or tracks');
    const live = cmdLines(spec, { project: '/p' }).filter((l) => l.startsWith(tool)).map((l) => l.split(' ')[1]);
    const runCmd = assay === 'integrate' ? 'run' : 'analyze';
    assert.equal(live.filter((c) => c === runCmd).length, 2, 'dry run line, then the real one');
    assert.deepEqual(live.filter((c) => c === 'status' || c === 'report'), ['status', 'report']);
  });
}

// ---------------------------------------------------------------- the three analysis pages
for (const assay of ASSAYS) {
  const spec = specs[assay], tool = `lab-${assay}`, k = keys[assay];

  test(`${assay}: config edits use only keys of the config schema, with the right type and values`, () => {
    const seen = new Set();
    for (const st of all[assay]) {
      const a = configArgs(cmdLines(spec, st));
      if (!a) continue;
      for (const [key, v, raw] of a.pairs) {
        seen.add(key);
        assert.ok(key in k.keys, `${key} is not a key of the ${assay} config schema (docs/data/${assay}_config_keys.json)`);
        const type = k.keys[key];
        if (type === 'number') assert.ok(raw && Number.isFinite(Number(v)), `${key} ${v}`);
        if (type === 'integer') assert.ok(raw && /^\d+$/.test(v), `${key} ${v}`);
        if (type === 'boolean') assert.ok(raw && ['true', 'false'].includes(v), `${key} ${v}`);
        if (type === 'string') assert.ok(!raw, `${key} is a string, written without :=`);
        if (type === 'boolean|string') assert.ok(!raw || ['true', 'false'].includes(v));
        if (k.enums[key] && !raw) assert.ok(k.enums[key].includes(v), `${key}=${v} not in ${k.enums[key]}`);
      }
    }
    for (const c of Object.values(spec.config)) assert.ok(seen.has(c.key), `config key ${c.key} is never written`);
    // defaults write nothing: no config step at all
    const none = configArgs(cmdLines(spec, { project: '/p' }));
    assert.equal(none, null, 'unchanged settings do not write the config');
    assert.ok(!/point the config/.test(text(spec, { project: '/p' })));
    const some = configArgs(cmdLines(spec, { project: '/p', padj: '0.05', log2fc: '1', genome: 'mm10' })).pairs.map((p) => p.join('|'));
    assert.deepEqual(some.sort(), ['analysis.log2fc_threshold|1|true', 'analysis.padj_threshold|0.05|true', 'references.organism|mouse|false', 'references.orgdb_package|org.Mm.eg.db|false', 'references.reference_alias|mm10|false']);
    assert.equal(configArgs(cmdLines(spec, { project: '/p', padj: 'abc' })), null, 'a non-number is not written');
  });

  test(`${assay}: which lines appear for which inputs`, () => {
    const mapped = text(spec, { project: '/p' }), matrix = text(spec, { project: '/p', input: 'matrix', count_matrix: '/m/counts.txt' });
    assert.ok(!/--count-matrix/.test(mapped.replace(/^#.*$/gm, '')) || assay === 'chipseq' && false);
    assert.match(matrix, /analyze .*--count-matrix '\/m\/counts\.txt'/);
    assert.ok(!/ init /.test(cmdLines(spec, { project: '/p', input: 'matrix' }).join('\n')), 'no init unless asked');
    assert.match(cmdLines(spec, { project: '/p', input: 'matrix', new_project: true, proj_name: 'x' }).join('\n'), /lab-\w+ init --project-dir '\/p' --name 'x'/);
    assert.ok(!/init/.test(cmdLines(spec, { project: '/p', input: 'mapped', new_project: true }).join('\n').replace(/^python3.*$/gms, '')), 'init only with a count matrix');
    // sample table and comparisons: written when given, left alone when not
    assert.match(mapped, /left as they are in the project/);
    const withTable = text(spec, { project: '/p', samples: ROWS, comparisons: COMPS });
    assert.match(withTable, /cat > '?\/p'?\/inputs\/metadata\.csv <<'EOF'/);
    assert.match(withTable, /cat > '?\/p'?\/inputs\/contrasts\.csv <<'EOF'/);
    assert.match(withTable, /KO_vs_WT,condition,WT,KO/);
    const noComps = text(spec, { project: '/p', samples: ROWS });
    assert.ok(!/contrasts\.csv <</.test(noComps));
    assert.match(noComps, /analyze needs at least one/);
    // tracks only on request, after the analysis
    assert.ok(!/ tracks /.test(mapped));
    const tr = cmdLines(spec, { project: '/p', tracks: true, run_name: 'rn' }).filter((l) => / tracks /.test(l));
    assert.equal(tr.length, 2); assert.ok(tr[0].endsWith('--dry-run')); assert.match(tr[1], /--analyze-run 'rn'$/);
    assert.deepEqual(cmdLines(spec, { project: '/p', tracks: true, dry_run: true }).filter((l) => / tracks /.test(l)), []);
    // run name reaches analyze and report
    const rn = cmdLines(spec, { project: '/p', run_name: "it's" }).filter((l) => / (analyze|report) /.test(l));
    assert.ok(rn.length === 3 && rn.every((l) => /--run-name 'it'\\''s'/.test(l)));
  });

  test(`${assay}: values are single-quoted, config edit and heredocs keep hostile text literal`, () => {
    const t = cmdLines(spec, { project: "/p/a'b $(id)", account: '`id`', partition: 'x;y', samples: [row("a'b", '$(id)', '1', { antibody: 'A' }), row('c', 'd', '2', { antibody: 'A' })], comparisons: [{ target: 'd', reference: '$(id)', id: '' }] });
    const check = t.find((l) => / check /.test(l));
    assert.match(check, /--project-dir '\/p\/a'\\''b \$\(id\)'/);
    const a = configArgs(t);
    assert.ok(a.pairs.some((p) => p[0] === 'project.slurm_account' && p[1] === '`id`'));
    assert.ok(a.pairs.some((p) => p[0] === 'slurm.partition' && p[1] === 'x;y'));
  });
}

test('atacseq: genome, motifs, spike-in; chipseq and proseq specifics', () => {
  const lines = (a, st) => cmdLines(specs[a], { project: '/p', ...st });
  const pairs = (a, st) => (configArgs(lines(a, st)) || { pairs: [] }).pairs.map((p) => p[0] + '=' + p[1]);
  assert.deepEqual(pairs('atacseq', { motif: true }), ['analysis.motif_enrichment.enabled=true']);
  assert.ok(!B.allFields(specs.atacseq).some((f) => f.id === 'spike'), 'ATAC-seq has no spike-in setting');
  // chipseq: assay type, motif default on (off writes false), spike-in keys, CUT&RUN needs a matrix
  assert.deepEqual(pairs('chipseq', { chip_assay: 'cutandrun' }), ['assay_type=cutandrun']);
  assert.deepEqual(pairs('chipseq', { motif: false }), ['analysis.motif_enrichment.enabled=false']);
  assert.deepEqual(pairs('chipseq', { spike: true, chip_assay: 'cuttag', spike_alias: 'E_coli', size_factor_file: '/f.tsv' }),
    ['assay_type=cuttag', 'spikein.enabled=true', 'spikein.spike_alias=E_coli', 'spikein.size_factor_file=/f.tsv']);
  assert.deepEqual(pairs('chipseq', { spike: true }), ['spikein.enabled=true']);
  const cr = text(specs.chipseq, { project: '/p', chip_assay: 'cutandrun' });
  assert.match(cr, /featureCounts -F SAF/); assert.match(cr, /analyze .*--count-matrix \/path\/to\/consensus_counts\.txt/);
  assert.ok(!/featureCounts/.test(text(specs.chipseq, { project: '/p' })) && !/--count-matrix/.test(text(specs.chipseq, { project: '/p' }).replace(/^#.*$/gm, '')));
  assert.match(text(specs.chipseq, { project: '/p', spike: true }), /no spike-in step in nf-core\/chipseq/);
  assert.ok(!/no spike-in step in nf-core\/chipseq/.test(text(specs.chipseq, { project: '/p', spike: true, size_factor_file: '/f' })));
  // proseq: library type, strandedness, spike-in strategy and size factors, TRE toggle, matrix inputs
  assert.deepEqual(pairs('proseq', { nascent: 'groseq', strand: 'forward', tre: 'false' }), ['proseq.assay_type=groseq', 'proseq.count_strandedness=forward', 'proseq.run_tre_analysis=false']);
  assert.deepEqual(pairs('proseq', { spike: true, genome: 'hg38_dm6' }), ['references.reference_alias=hg38_dm6', 'references.organism=human', 'references.orgdb_package=org.Hs.eg.db', 'spikein.enabled=true']);
  assert.deepEqual(pairs('proseq', { spike: true, size_factor_file: '/f.tsv' }), ['spikein.enabled=true', 'spikein.size_factor_file=/f.tsv']);
  assert.deepEqual(pairs('proseq', { spike: true, genome: 'hg38_dm6', size_factor_file: '/f.tsv' }), ['references.reference_alias=hg38_dm6', 'references.organism=human', 'references.orgdb_package=org.Hs.eg.db', 'spikein.enabled=true'], 'a combined genome needs no file');
  assert.match(text(specs.proseq, { project: '/p', spike: true }), /check stops until you set one of them/);
  assert.ok(!/check stops until you set one/.test(text(specs.proseq, { project: '/p', spike: true, genome: 'hg38_dm6' })));
  assert.deepEqual(pairs('proseq', { input: 'matrix', tss_matrix: '/t.tsv', strand: 'reverse', tre: 'true', min_mapq: '20' }), ['proseq.tss_count_matrix=/t.tsv'], 'count settings do not apply to a matrix');
  const m = lines('proseq', { input: 'matrix', count_matrix: '/b.tsv' }).filter((l) => /^lab-proseq (check|analyze)/.test(l));
  assert.ok(m.every((l) => /--count-matrix \/b\.tsv|--count-matrix '\/b\.tsv'/.test(l)), 'check and analyze both get the matrix');
  assert.deepEqual(pairs('proseq', { tss_up: '100', tss_down: '250', body_start: '1500', rep_check: false, skip_dup: true, min_mapq: '30' }),
    ['proseq.tss_window_upstream=100', 'proseq.tss_window_downstream=250', 'proseq.body_start_bp=1500', 'proseq.count_min_mapq=30', 'proseq.count_skip_duplicates=true', 'proseq.replicate_check=false']);
});

// ---------------------------------------------------------------- integrate
test('integrate: the config the page writes is valid YAML with only schema keys, layers and assays', () => {
  const spec = specs.integrate, k = keys.integrate;
  const walk = (o, prefix) => Object.entries(o).forEach(([key, v]) => {
    const dotted = prefix + key;
    if (['contrasts'].includes(key) && prefix === 'integrate.') return;
    if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, dotted + '.');
    else assert.ok(dotted in k.keys, `${dotted} is not in the integrate config schema`);
  });
  for (const st of all.integrate) {
    const lines = cmdLines(spec, st), cfg = lines.find((l) => /integrate_config\.yaml <<'EOF'/.test(l));
    const y = loadYamlText(cfg.split('\n').slice(1, -1).join('\n'));
    walk(y, '');
    const c = y.integrate.contrasts;
    assert.equal(c.length, 1);
    for (const key of Object.keys(c[0])) assert.ok(k.contrast_keys.includes(key), key);
    const names = new Set();
    for (const l of c[0].layers || []) {
      for (const key of Object.keys(l)) assert.ok(k.layer_keys.includes(key), key);
      assert.ok(k.layer_assays.includes(l.assay)); assert.ok(!names.has(l.name), `layer name ${l.name} repeats`); names.add(l.name);
      assert.ok(typeof l.run === 'string' && l.run);
    }
  }
  assert.deepEqual(Object.values(spec.config).map((c) => c.key).filter((x) => !(x in k.keys)), []);
  // which layers and values reach the file
  const y = (st) => loadYamlText(cmdLines(spec, { project: '/p', ...st }).find((l) => /<<'EOF'/.test(l)).split('\n').slice(1, -1).join('\n'));
  const full = y({ contrast_id: 'T_vs_C', contrast_label: "it's", use_rna: true, rna_run: '/r/rna', use_proseq: true, proseq_run: '/r/pro', use_protein: true, protein_run: '/r/prot', protein_margin: '0.4', protein_hours: '48',
    use_atac: true, atac_run: '/r/atac', use_chip1: true, chip1_label: 'H3K27me3', chip1_run: '/r/chip', chip1_cid: 'H3K27me3_T_vs_C', chip1_repr: true, use_chip2: true, chip2_label: 'H3K27ac', chip2_run: '/r/chip',
    padj: '0.1', log2fc: '1', gene_key: 'gene_id', genes: 'MYC, FOS', gmt: '/g.gmt', pr_on: false, account: 'a', partition: 'p', proj_name: 'n' });
  assert.equal(full.integrate.contrasts[0].label, "it's");
  assert.deepEqual(full.integrate.contrasts[0].layers.map((l) => [l.name, l.assay]), [['rna', 'rnaseq'], ['proseq', 'proseq'], ['protein', 'proteomics'], ['atac', 'atacseq'], ['h3k27me3', 'chipseq'], ['h3k27ac', 'chipseq']]);
  const ls = full.integrate.contrasts[0].layers;
  assert.equal(ls[2].equivalence_margin, 0.4); assert.equal(ls[2].timepoint_hours, 48); assert.equal(ls[4].expected_sign, -1); assert.equal(ls[4].contrast_id, 'H3K27me3_T_vs_C');
  assert.ok(!('expected_sign' in ls[5]) && !('contrast_id' in ls[0]));
  assert.deepEqual(full.integrate.thresholds, { padj: 0.1, log2fc: 1 });
  assert.equal(full.integrate.gene_key, 'gene_id'); assert.deepEqual(full.integrate.gene_cards.genes, ['MYC', 'FOS']); assert.deepEqual(full.integrate.genesets.gmt, ['/g.gmt']);
  assert.equal(full.integrate.proseq_rnaseq.enabled, false); assert.equal(full.slurm.partition, 'p'); assert.deepEqual(full.project, { name: 'n', slurm_account: 'a' });
  // defaults: only the contrast; two marks with the same label get different names; no layer, no layers line
  const d = y({ use_rna: true });
  assert.deepEqual(Object.keys(d), ['integrate']); assert.deepEqual(Object.keys(d.integrate), ['contrasts']);
  assert.equal(d.integrate.contrasts[0].id, 'Treat_vs_Ctrl', 'the placeholder id when empty');
  const same = y({ use_chip1: true, chip1_label: 'H3K4me3', use_chip2: true, chip2_label: 'h3k4me3' }).integrate.contrasts[0].layers.map((l) => l.name);
  assert.deepEqual(same, ['h3k4me3', 'h3k4me3_2']);
  assert.match(text(spec, { project: '/p' }), /Tick at least one layer/);
  assert.match(text(spec, { project: '/p', use_atac: true }), /Peak layers \(ATAC, ChIP\)/);
  assert.ok(!/Tick at least one/.test(text(spec, { project: '/p', use_rna: true })));
  // hostile text stays literal in the heredoc and YAML-quoted
  const h = y({ use_rna: true, rna_run: "/r/it's $(id) # not a comment", contrast_id: 'a: b' });
  assert.equal(h.integrate.contrasts[0].layers[0].run, "/r/it's $(id) # not a comment"); assert.equal(h.integrate.contrasts[0].id, 'a: b');
});

// ---------------------------------------------------------------- against the real pipelines
const run = (a, args, opts = {}) => spawnSync('python3', ['-m', `lab_${a}`, ...args], { env: labEnv(a), encoding: 'utf8', ...opts });

for (const assay of ASSAYS) {
  const tool = `lab-${assay}`, spec = specs[assay];
  labTest(`${assay}: the fixture is what \`${tool} init\` writes; the edited config loads (schema-valid) and keeps its comments`, () => {
    const dir = mkdtempSync(path.join(tmpdir(), `${assay}-`));
    const init = run(assay, ['init', '--project-dir', path.join(dir, `my_${assay}`)]);
    assert.equal(init.status, 0, init.stderr);
    const fixture = path.join(root, `tests/fixtures/${assay}_project_config.yaml`);
    assert.equal(readFileSync(path.join(dir, `my_${assay}/inputs/project_config.yaml`), 'utf8'), readFileSync(fixture, 'utf8'), `fixture drifted: copy the new init output over tests/fixtures/${assay}_project_config.yaml`);
    const comments = (t) => t.split('\n').filter((l) => /^\s*#/.test(l));
    const edited = [];
    for (const st of all[assay].filter((_, i) => i % 2 === 0)) {
      const proj = path.join(dir, 'p'); mkdirSync(path.join(proj, 'inputs'), { recursive: true });
      writeFileSync(path.join(proj, 'inputs/project_config.yaml'), readFileSync(fixture));
      const lines = cmdLines(spec, { ...st, project: proj });
      const cmd = lines.find((l) => l.startsWith('python3 - '));
      if (!cmd) continue;
      const r = spawnSync('bash', ['-c', cmd], { cwd: dir, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      const cfg = path.join(proj, 'inputs/project_config.yaml'), after = readFileSync(cfg, 'utf8');
      edited.push(after);
      assert.ok(after.endsWith('\n') && !after.endsWith('\n\n'));
      const orig = readFileSync(fixture, 'utf8');
      assert.deepEqual(comments(after).filter((l) => !/partition: <name>/.test(l)), comments(orig).filter((l) => !/partition: <name>/.test(l)), 'comments survive');
      // the pipeline's own loader (schema validation included) accepts it, and sees what the page asked for
      const v = spawnSync('python3', ['-c', `import sys, json
from lab_${assay}.cli import load_config
c = load_config(sys.argv[1]); print(json.dumps(c))`, cfg], { env: labEnv(assay), encoding: 'utf8' });
      assert.equal(v.status, 0, v.stderr + after);
      const c = JSON.parse(v.stdout), pairs = configArgs(lines).pairs;
      for (const [key, val, raw] of pairs) {
        let cur = c; for (const p of key.split('.')) cur = cur[p];
        assert.equal(String(cur), raw ? val : val.replace(/^~/, process.env.HOME || ''), key);
      }
      // running the edit again changes nothing
      spawnSync('bash', ['-c', cmd], { cwd: dir, encoding: 'utf8' });
      assert.equal(readFileSync(cfg, 'utf8'), after, 'idempotent');
    }
    assert.ok(edited.length > 10);
    // organism: a changed genome replaces the init values
    const y = loadYamlText(edited.find((t) => /reference_alias: mm10/.test(t)));
    assert.equal(y.references.organism, 'mouse'); assert.equal(y.references.orgdb_package, 'org.Mm.eg.db');
  });
}

labTest('integrate: the page\'s config loads through load_config (schema) and `lab-integrate check` resolves its layers on synthetic runs', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'integ-'));
  const init = run('integrate', ['init', '--project-dir', path.join(dir, 'proj')]);
  assert.equal(init.status, 0, init.stderr);
  for (const st of all.integrate.filter((_, i) => i % 4 === 0)) {
    const cmd = cmdLines(specs.integrate, { ...st, project: path.join(dir, 'proj') }).find((l) => /<<'EOF'/.test(l));
    assert.equal(spawnSync('bash', ['-c', cmd], { cwd: dir, encoding: 'utf8' }).status, 0);
    const v = spawnSync('python3', ['-c', 'import sys\nfrom lab_integrate.cli import load_config\nload_config(sys.argv[1])', path.join(dir, 'proj/inputs/integrate_config.yaml')], { env: labEnv('integrate'), encoding: 'utf8' });
    assert.equal(v.status, 0, v.stderr);
  }
  // synthetic analyze runs (the lab's fixture maker, laid out as the pipelines write them), then `check` on the config the page writes
  const fx = path.join(lab, 'lab-integrate/tests/make_fixtures.py');
  if (!existsSync(fx)) return;
  const out = path.join(dir, 'fx');
  assert.equal(spawnSync('python3', [fx, out, '--genes', '80'], { env: labEnv('integrate'), encoding: 'utf8' }).status, 0);
  const place = { rna: ['rna.tsv.gz', 'deseq2/T_vs_C_deseq2_results.tsv'], proseq: ['proseq.tsv.gz', 'deseq2_genebody/T_vs_C_genebody_deseq2_results.tsv'], protein: ['proteomics.tsv.gz', 'dep2/tables/T_vs_C_dep2_results.tsv'] };
  const st = { project: path.join(dir, 'proj'), contrast_id: 'T_vs_C' };
  for (const [layer, [src, dest]] of Object.entries(place)) {
    const run = path.join(dir, 'runs', layer, 'T_vs_C'), target = path.join(run, 'T_vs_C', dest);
    mkdirSync(path.dirname(target), { recursive: true });
    const r = spawnSync('python3', ['-c', 'import gzip, sys; open(sys.argv[2], "wb").write(gzip.open(sys.argv[1]).read())', path.join(out, src), target]);
    assert.equal(r.status, 0, String(r.stderr));
    st[`use_${layer}`] = true; st[`${layer}_run`] = run;
  }
  const cmd = cmdLines(specs.integrate, st).find((l) => /<<'EOF'/.test(l));
  assert.equal(spawnSync('bash', ['-c', cmd], { cwd: dir, encoding: 'utf8' }).status, 0);
  const chk = run('integrate', ['check', '--project-dir', path.join(dir, 'proj'), '--config', path.join(dir, 'proj/inputs/integrate_config.yaml')]);
  assert.equal(chk.status, 0, chk.stderr + chk.stdout);
  assert.match(chk.stdout, /rna/); assert.match(chk.stdout, /protein/);
});
