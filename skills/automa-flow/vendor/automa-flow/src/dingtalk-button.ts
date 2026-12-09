import { createHash } from 'node:crypto';
import { WorkflowBuilder } from './builder/builder.js';
import { getRegistry } from './registry.js';
import type { AutomaWorkflowJson } from './types.js';

export interface DingtalkButtonConfig {
  baseId: string;
  tableId: string;
  launchUrlFieldId: string;
  buttonFieldId: string;
  targetUrl: string;
  marker: string;
  proofMarker?: string;
  buttonText?: string;
  name?: string;
  mustHaveFieldId: string;
  recordIds?: string[];
}

interface EntryPatch {
  recordId: string;
  cells: Record<string, { text: string; link: string }>;
}

export interface DingtalkButtonBundle {
  newRowEntryWorkflow: Record<string, unknown>;
  buttonFieldConfigProposal: Record<string, unknown>;
  existingRowEntryPatch?: EntryPatch[];
  readonlyWakeup: AutomaWorkflowJson;
  rowScope: string;
  routingContract: {
    version: string;
    generator: string;
    automaVersion: string;
    baseId: string;
    tableId: string;
    launchUrlFieldId: string;
    buttonFieldId: string;
    targetUrl: string;
    main: { marker: string; urlPrefix: string };
    proof: { marker: string; urlPrefix: string };
    scopeInputVariable: string;
    scopeOutputVariables: string[];
    readiness: string;
    mustHaveFieldId: string;
  };
}

const CONFIG_KEYS = new Set([
  'baseId', 'tableId', 'launchUrlFieldId', 'buttonFieldId', 'targetUrl', 'marker',
  'proofMarker', 'buttonText', 'name', 'mustHaveFieldId', 'recordIds',
]);
const ID = /^[A-Za-z0-9_-]{1,160}$/;
const MARKER = /^[A-Za-z0-9_-]{12,128}$/;
const SECRET_QUERY_KEY = /(?:token|signature|secret|password|passwd|credential|authorization|cookie|session|api[_-]?key|access[_-]?key|auth[_-]?key|client[_-]?key|^auth$|^code$|^sig$|^key$|^x-(?:amz|tos)-)/i;
const INPUT_VARIABLE = 'dingtalkEntryUrl';

function isJwtValue(value: string): boolean {
  if (!/^eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(value)) return false;
  const [headerPart, payloadPart] = value.split('.');
  try {
    const header = JSON.parse(Buffer.from(headerPart!, 'base64url').toString('utf8')) as unknown;
    const payload = JSON.parse(Buffer.from(payloadPart!, 'base64url').toString('utf8')) as unknown;
    return Boolean(header && typeof header === 'object' && !Array.isArray(header)
      && typeof (header as Record<string, unknown>).alg === 'string'
      && payload && typeof payload === 'object' && !Array.isArray(payload));
  } catch {
    return false;
  }
}

function requireId(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string' || !ID.test(value)) {
    throw new Error(`${name} 必须是1至160字符的 URL 安全 ID`);
  }
}

function requireMarker(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string' || !MARKER.test(value)) {
    throw new Error(`${name} 必须是12至128字符的 ASCII 字母、数字、下划线或连字符`);
  }
}

function textOption(value: unknown, fallback: string, name: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !value.trim() || value.length > 120 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`${name} 必须是1至120字符的单行文本`);
  }
  return value;
}

function targetUrl(value: unknown): URL {
  if (typeof value !== 'string' || !value || /[\s\u0000-\u001f\u007f\\]/.test(value)) {
    throw new Error('targetUrl 必须是用户选择的 HTTPS 业务页面 URL');
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('targetUrl 不是合法的绝对 URL');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || value.includes('#')) {
    throw new Error('targetUrl 必须使用 HTTPS，且不能包含账号、密码或 fragment');
  }
  for (const [key, item] of parsed.searchParams) {
    if (SECRET_QUERY_KEY.test(key) || /^bearer\s/i.test(item) || isJwtValue(item)) {
      throw new Error('targetUrl 查询参数不能包含凭据或签名');
    }
  }
  return parsed;
}

function independentProofMarker(config: DingtalkButtonConfig, url: URL): string {
  if (config.proofMarker !== undefined) {
    requireMarker(config.proofMarker, 'proofMarker');
    if (config.marker.includes(config.proofMarker) || config.proofMarker.includes(config.marker)) {
      throw new Error('marker 与 proofMarker 必须互不为子串，避免同时唤起');
    }
    return config.proofMarker;
  }
  const hash = createHash('sha256').update(JSON.stringify([url.href, config.baseId, config.tableId, config.marker])).digest('hex');
  const proof = [`automa-proof-${hash.slice(0, 24)}`, `proof-${hash}`, `p_${hash}`]
    .find((candidate) => !candidate.includes(config.marker) && !config.marker.includes(candidate));
  if (!proof) throw new Error('无法生成独立 proofMarker，请显式指定');
  return proof;
}

function entryPrefix(config: DingtalkButtonConfig, url: URL, marker: string): string {
  return `${url.href}#${marker}?baseId=${encodeURIComponent(config.baseId)}&tableId=${encodeURIComponent(config.tableId)}&recordId=`;
}

function scopeGuard(config: DingtalkButtonConfig, url: URL, marker: string): string {
  return `const entryScopeRawUrl = automaRefData('variables', '${INPUT_VARIABLE}');
if (typeof entryScopeRawUrl !== 'string' || /[\\s\\u0000-\\u001f\\u007f\\\\]/.test(entryScopeRawUrl)) {
  throw new Error('入口 URL 无效，已停止执行。');
}
const entryScopeUrl = new URL(entryScopeRawUrl);
if (entryScopeUrl.origin !== ${JSON.stringify(url.origin)} ||
    entryScopeUrl.pathname !== ${JSON.stringify(url.pathname)} ||
    entryScopeUrl.search !== ${JSON.stringify(url.search)} ||
    entryScopeUrl.username || entryScopeUrl.password) {
  throw new Error('入口页面不属于已确认业务范围，已停止执行。');
}
const entryScopePrefix = ${JSON.stringify(`#${marker}?`)};
if (!entryScopeUrl.hash.startsWith(entryScopePrefix)) {
  throw new Error('入口标记不匹配，已停止执行。');
}
const entryScopeParams = new URLSearchParams(entryScopeUrl.hash.slice(entryScopePrefix.length));
const entryScopeNames = Array.from(entryScopeParams.keys());
if (entryScopeNames.length !== 3 ||
    entryScopeParams.getAll('baseId').length !== 1 ||
    entryScopeParams.getAll('tableId').length !== 1 ||
    entryScopeParams.getAll('recordId').length !== 1) {
  throw new Error('入口定位参数缺失、重复或包含额外参数，已停止执行。');
}
const targetBaseId = entryScopeParams.get('baseId');
const targetTableId = entryScopeParams.get('tableId');
const targetRecordId = entryScopeParams.get('recordId');
if (targetBaseId !== ${JSON.stringify(config.baseId)} ||
    targetTableId !== ${JSON.stringify(config.tableId)} ||
    typeof targetRecordId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(targetRecordId)) {
  throw new Error('入口表格或记录定位不匹配，已停止执行。');
}
automaSetVariable('targetBaseId', targetBaseId);
automaSetVariable('targetTableId', targetTableId);
automaSetVariable('targetRecordId', targetRecordId);
automaSetVariable('rowScopeValidated', true);
`;
}

/** Generate reviewable local artifacts. This function performs no remote operations. */
export function buildDingtalkButtonBundle(config: DingtalkButtonConfig): DingtalkButtonBundle {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('配置必须是 JSON object');
  for (const key of Object.keys(config)) {
    if (!CONFIG_KEYS.has(key)) throw new Error(`未知配置项：${key}`);
  }
  for (const key of ['baseId', 'tableId', 'launchUrlFieldId', 'buttonFieldId'] as const) requireId(config[key], key);
  requireMarker(config.marker, 'marker');
  requireId(config.mustHaveFieldId, 'mustHaveFieldId');
  if (config.launchUrlFieldId === config.buttonFieldId || config.mustHaveFieldId === config.launchUrlFieldId) {
    throw new Error('入口辅助列必须与按钮列和可选就绪字段分开');
  }
  if (config.recordIds !== undefined) {
    if (!Array.isArray(config.recordIds) || config.recordIds.length > 10000) throw new Error('recordIds 必须是至多10000项的已有记录 ID 数组');
    for (const recordId of config.recordIds) requireId(recordId, 'recordIds');
    if (new Set(config.recordIds).size !== config.recordIds.length) throw new Error('recordIds 不能重复');
  }
  const url = targetUrl(config.targetUrl);
  const proofMarker = independentProofMarker(config, url);
  const buttonText = textOption(config.buttonText, '运行本行', 'buttonText');
  const name = textOption(config.name, '钉钉逐行浏览器入口', 'name');
  const mainPrefix = entryPrefix(config, url, config.marker);
  const proofPrefix = entryPrefix(config, url, proofMarker);
  const guard = scopeGuard(config, url, config.marker);
  const builder = new WorkflowBuilder({
    name: `${name}｜只读唤起验证`,
    description: '验证已导入工作流的访问网页触发和原行定位。业务运行需单独拼接主工作流并验收。',
    globalData: {},
    settings: { restartTimes: 0, reuseLastState: false, notification: false, onError: 'stop-workflow' },
  });
  const trigger = builder.addBlock('trigger', {
    id: 'entry-trigger', data: { type: 'visit-web', url: `#${proofMarker}?`, isUrlRegex: false },
  });
  const tab = builder.addBlock('tab-url', {
    id: 'entry-url', data: { type: 'active-tab', assignVariable: true, variableName: INPUT_VARIABLE, saveData: false },
  });
  const background = builder.addBlock('javascript-code', {
    id: 'entry-scope', data: { context: 'background', code: `${scopeGuard(config, url, proofMarker)}automaNextBlock();` },
  });
  const website = builder.addBlock('javascript-code', {
    id: 'entry-proof', data: { context: 'website', code: `const proofRecordId = automaRefData('variables', 'targetRecordId');
console.info('钉钉原行唤起验证通过', proofRecordId);
automaSetVariable('dingtalkProofPassed', true);
automaNextBlock();` },
  });
  builder.chain([trigger, tab, background, website]);

  return {
    newRowEntryWorkflow: {
      version: 'workflow-dsl/v1', name: `${name}｜新行补充入口`,
      description: '新行创建后仅补充入口辅助列。启用前核对现表字段、当前服务端 DSL 和就绪条件。',
      trigger: 'start', steps: {
        start: { type: 'WhenRecordCreated', next: 'writeEntry', data: {
          sheetId: config.tableId, mustHaveFields: config.mustHaveFieldId,
        } },
        writeEntry: { type: 'UpdateRecord', next: null, data: {
          sheetId: config.tableId,
          target: { type: 'previous', step: 'start', rowId: { ref: '$.start.rowId' } },
          values: { [config.launchUrlFieldId]: { link: { url: [mainPrefix, { ref: '$.start.rowId' }], text: buttonText } } },
        } },
      },
    },
    buttonFieldConfigProposal: {
      kind: 'existing-button-config-proposal/v1', baseId: config.baseId, tableId: config.tableId,
      fieldId: config.buttonFieldId,
      requiresCurrentConfigReadback: true,
      mergeInstruction: '读取已有按钮配置，保留现场文字、颜色和点击次数设置，再合并 operationType 与 linkConfig。',
      config: { text: buttonText, color: '#3F85FF', isButtonOnlyClickOnce: false,
        operationType: 'open_link', linkConfig: { linkType: 'bind-field', boundFieldId: config.launchUrlFieldId } },
    },
    ...(config.recordIds?.length ? { existingRowEntryPatch: config.recordIds.map((recordId) => ({
      recordId, cells: { [config.launchUrlFieldId]: { text: buttonText, link: mainPrefix + encodeURIComponent(recordId) } },
    })) } : {}),
    readonlyWakeup: builder.emit(),
    rowScope: guard,
    routingContract: {
      version: 'dingtalk-row-entry/v1', generator: 'automa-flow/dingtalk-button-bundle/v1',
      automaVersion: getRegistry().source.automaVersion,
      baseId: config.baseId, tableId: config.tableId,
      launchUrlFieldId: config.launchUrlFieldId, buttonFieldId: config.buttonFieldId,
      targetUrl: url.href, main: { marker: config.marker, urlPrefix: mainPrefix },
      proof: { marker: proofMarker, urlPrefix: proofPrefix },
      scopeInputVariable: INPUT_VARIABLE,
      scopeOutputVariables: ['targetBaseId', 'targetTableId', 'targetRecordId', 'rowScopeValidated'],
      readiness: 'new-row-trigger-requires-one-confirmed-field',
      mustHaveFieldId: config.mustHaveFieldId,
    },
  };
}
