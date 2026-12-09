import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { buildDingtalkButtonBundle } from '../src/dingtalk-button.js';
import type { DingtalkButtonConfig } from '../src/dingtalk-button.js';
import { inspectRuntimePrerequisites } from '../src/doctor.js';
import { lintWorkflow } from '../src/lint/lint.js';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const fixture = JSON.parse(readFileSync(join(root, 'test/fixtures/dingtalk-button.config.json'), 'utf8')) as DingtalkButtonConfig;
const cli = ['--import', 'tsx', 'src/cli/index.ts'];

function runScope(code: string, url: unknown): Record<string, unknown> {
  const variables: Record<string, unknown> = {};
  runInNewContext(code, {
    URL, URLSearchParams,
    automaRefData: (kind: string, name: string) => {
      expect([kind, name]).toEqual(['variables', 'dingtalkEntryUrl']);
      return url;
    },
    automaSetVariable: (name: string, value: unknown) => { variables[name] = value; },
  });
  return variables;
}

describe('钉钉原行入口离线生成', () => {
  it('固定配置产生逐字一致的文件对象，动态和已有行都只写入口辅助列', () => {
    const bundle = buildDingtalkButtonBundle(fixture);
    expect(bundle).toEqual(buildDingtalkButtonBundle(fixture));
    const workflow = bundle.newRowEntryWorkflow as {
      version: string; trigger: string; steps: Record<string, { type: string; data: Record<string, unknown> }>;
    };
    expect(workflow.version).toBe('workflow-dsl/v1');
    expect(workflow.trigger).toBe('start');
    expect(workflow.steps.start).toMatchObject({
      type: 'WhenRecordCreated', data: { sheetId: fixture.tableId, mustHaveFields: fixture.mustHaveFieldId },
    });
    expect(workflow.steps.writeEntry!.data).toEqual({
      sheetId: fixture.tableId,
      target: { type: 'previous', step: 'start', rowId: { ref: '$.start.rowId' } },
      values: { [fixture.launchUrlFieldId]: { link: {
        text: fixture.buttonText, url: [bundle.routingContract.main.urlPrefix, { ref: '$.start.rowId' }],
      } } },
    });
    expect(bundle.existingRowEntryPatch).toHaveLength(2);
    for (const row of bundle.existingRowEntryPatch!) {
      expect(Object.keys(row.cells)).toEqual([fixture.launchUrlFieldId]);
      expect(row.cells[fixture.launchUrlFieldId]!.link).toBe(bundle.routingContract.main.urlPrefix + row.recordId);
      expect(runScope(bundle.rowScope, row.cells[fixture.launchUrlFieldId]!.link).targetRecordId).toBe(row.recordId);
    }
    expect(bundle.buttonFieldConfigProposal).toMatchObject({
      fieldId: fixture.buttonFieldId, requiresCurrentConfigReadback: true,
      config: { operationType: 'open_link', linkConfig: { linkType: 'bind-field', boundFieldId: fixture.launchUrlFieldId } },
    });
    expect(buildDingtalkButtonBundle({ ...fixture, recordIds: [] }).existingRowEntryPatch).toBeUndefined();
  });

  it('原生URL输入的严格guard接受固定query和URL编码记录ID，在认证前声明原表定位', () => {
    const bundle = buildDingtalkButtonBundle(fixture);
    const variables = runScope(bundle.rowScope, bundle.routingContract.main.urlPrefix + '%44EMO_ROW_01');
    expect(variables).toEqual({ targetBaseId: fixture.baseId, targetTableId: fixture.tableId,
      targetRecordId: 'DEMO_ROW_01', rowScopeValidated: true });
    expect(bundle.rowScope).not.toMatch(/secrets@|\$\$|credential|fetch\s*\(|automaNextBlock/);
  });

  it('接受普通版本号query，同时拒绝有JSON认证头和claims的JWT参数值', () => {
    const target = 'https://creator.douyin.com/creator-micro/content/upload?version=1.2.3';
    const bundle = buildDingtalkButtonBundle({ ...fixture, targetUrl: target });
    expect(runScope(bundle.rowScope, bundle.routingContract.main.urlPrefix + 'DEMO_ROW_01').targetRecordId).toBe('DEMO_ROW_01');
    expect(() => runScope(bundle.rowScope, bundle.routingContract.main.urlPrefix.replace('version=1.2.3', 'version=1.2.4') + 'DEMO_ROW_01')).toThrow();
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const claims = Buffer.from(JSON.stringify({ sub: 'synthetic-demo', exp: 2000000000 })).toString('base64url');
    const signature = Buffer.from('synthetic-validation-signature').toString('base64url');
    expect(() => buildDingtalkButtonBundle({ ...fixture,
      targetUrl: `${target}&context=${header}.${claims}.${signature}`,
    })).toThrow('查询参数不能包含凭据或签名');
  });

  it.each([
    ['host', (url: string) => url.replace('creator.douyin.com', 'other.douyin.com')],
    ['path', (url: string) => url.replace('/content/upload', '/content/manage')],
    ['fixed query', (url: string) => url.replace('?type=post', '?type=video')],
    ['extra fixed query', (url: string) => url.replace('?type=post', '?type=post&debug=1')],
    ['scheme', (url: string) => url.replace('https:', 'http:')],
    ['marker', (url: string) => url.replace(fixture.marker, 'unrelated-marker-01')],
    ['base', (url: string) => url.replace('baseId=DEMO_BASE_01', 'baseId=OTHER_BASE')],
    ['table', (url: string) => url.replace('tableId=DEMO_TABLE_01', 'tableId=OTHER_TABLE')],
    ['duplicate parameter', (url: string) => url + '&recordId=DEMO_ROW_02'],
    ['extra parameter', (url: string) => url + '&operatorId=someone'],
    ['missing parameter', (url: string) => url.replace('&tableId=DEMO_TABLE_01', '')],
    ['invalid record', (url: string) => url.replace('DEMO_ROW_01', 'invalid%2Frow')],
    ['empty record', (url: string) => url.replace('DEMO_ROW_01', '')],
    ['userinfo', (url: string) => url.replace('https://', 'https://user:pass@')],
    ['whitespace', (url: string) => url + ' '],
  ])('拒绝%s输入且不留下任何成功变量', (_name, alter) => {
    const bundle = buildDingtalkButtonBundle(fixture);
    expect(() => runScope(bundle.rowScope, alter(bundle.routingContract.main.urlPrefix + 'DEMO_ROW_01'))).toThrow();
  });

  it('proof与主业务标记互不字面命中，proof只有原生URL读取及JS日志和变量', () => {
    const bundle = buildDingtalkButtonBundle(fixture);
    const proof = bundle.readonlyWakeup;
    expect(lintWorkflow(proof)).toEqual([]);
    expect(proof.drawflow.nodes.map((node) => node.label)).toEqual(['trigger', 'tab-url', 'javascript-code', 'javascript-code']);
    expect(proof.settings).toMatchObject({ restartTimes: 0, reuseLastState: false, notification: false });
    expect(proof.globalData).toBe('{}');
    const trigger = proof.drawflow.nodes[0]!;
    expect(trigger.data).toMatchObject({ type: 'visit-web', isUrlRegex: false });
    expect(bundle.routingContract.main.urlPrefix).not.toContain(String(trigger.data.url));
    expect(bundle.routingContract.proof.urlPrefix).not.toContain(`#${fixture.marker}?`);
    const scope = proof.drawflow.nodes[2]!.data.code as string;
    expect(runScope(scope.replace('automaNextBlock();', ''), bundle.routingContract.proof.urlPrefix + 'ROW_1').targetRecordId).toBe('ROW_1');
    expect(() => runScope(bundle.rowScope, bundle.routingContract.proof.urlPrefix + 'ROW_1')).toThrow();
    const website = proof.drawflow.nodes[3]!.data.code as string;
    expect(website).toContain('console.info');
    expect(website).not.toMatch(/fetch|chrome\.|browser\.|document\.|window\.|location|upload|webhook/i);
    const doctor = inspectRuntimePrerequisites(proof);
    expect(doctor.secrets).toEqual([]);
    expect(doctor.storageVariables).toEqual([]);
    const unusual = buildDingtalkButtonBundle({ ...fixture, marker: 'automa-proof' });
    expect(unusual.routingContract.proof.marker).not.toContain('automa-proof');
  });

  it.each([
    { targetUrl: undefined }, { targetUrl: 'http://creator.douyin.com/upload' },
    { targetUrl: 'https://user:pass@creator.douyin.com/upload' }, { targetUrl: 'https://creator.douyin.com/upload#' },
    { targetUrl: 'https://creator.douyin.com/upload?access_token=secret' },
    { targetUrl: 'https://creator.douyin.com/upload?x-tos-signature=secret' },
    { targetUrl: 'https://creator.douyin.com/upload?%74oken=secret' },
    { marker: 'short' }, { marker: '标记-with-unicode' }, { proofMarker: fixture.marker + '-proof' },
    { proofMarker: fixture.marker.slice(0, 12) }, { baseId: '../OTHER' }, { tableId: '' },
    { mustHaveFieldId: undefined }, { mustHaveFieldId: ['TITLE_1', 'TITLE_2'] },
    { recordIds: ['ROW_1', 'ROW_1'] }, { recordIds: ['invalid/row'] },
    { launchUrlFieldId: fixture.buttonFieldId }, { mustHaveFieldId: fixture.launchUrlFieldId },
    { operatorId: 'unrequested-operator' }, { appSecret: 'unrequested-secret' },
  ])('拒绝无效或越界配置%j', (patch) => {
    expect(() => buildDingtalkButtonBundle({ ...fixture, ...patch } as DingtalkButtonConfig)).toThrow();
  });

  it('CLI只生成本地文件，proof通过production和NL门禁，输出目录重用明确拒绝', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'automa-dingtalk-bundle-')), 'bundle');
    const config = join(root, 'test/fixtures/dingtalk-button.config.json');
    const generated = execFileSync('node', [...cli, 'dingtalk-button-bundle', '--config', config, '--out-dir', out], { cwd: root, encoding: 'utf8' });
    expect(generated).toContain('已离线生成 6 个文件');
    expect(readdirSync(out).sort()).toEqual(['button-field-config.proposal.json', 'existing-row-entry-patch.json',
      'new-row-entry.workflow.json', 'readonly-wakeup.automa.json', 'routing-contract.json', 'row-scope.js']);
    const proof = join(out, 'readonly-wakeup.automa.json');
    expect(execFileSync('node', [...cli, 'validate', proof, '--production'], { cwd: root, encoding: 'utf8' })).toContain('生产静态门禁');
    expect(execFileSync('node', [...cli, 'check-nl-case', 'test/nl-cases/dingtalk-button-wakeup.md', proof], { cwd: root, encoding: 'utf8' })).toContain('通过');
    const rerun = spawnSync('node', [...cli, 'dingtalk-button-bundle', '--config', config, '--out-dir', out], { cwd: root, encoding: 'utf8' });
    expect(rerun.status).toBe(1);
    expect(rerun.stderr).toContain('输出目录已有生成文件');
    const invalidFile = join(dirname(out), 'invalid.json');
    writeFileSync(invalidFile, JSON.stringify({ ...fixture, authToken: 'forbidden' }));
    const invalid = spawnSync('node', [...cli, 'dingtalk-button-bundle', '--config', invalidFile, '--out-dir', out + '-invalid'], { cwd: root, encoding: 'utf8' });
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain('未知配置项');
  });
});
