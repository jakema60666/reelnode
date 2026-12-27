/**
 * ReelNode - nodeRegistry.js
 * 节点注册表（纯函数、ESM、零依赖、不可变深冻结）。
 *
 * 职责：
 * 1. 节点声明校验：每个节点类型声明 ports（输入/输出端口）、tools（可用工具）、
 *    render（渲染声明），声明不合法在注册时即报错，不带病进画布。
 * 2. 注册即扩展：新节点只需 registerNode 加一条声明，boot 只读注册表生成的
 *    manifest（buildBootManifest），不为新节点改 boot 代码。
 * 3. 重复注册拦截：同一 type 二次注册直接抛 DUPLICATE_NODE_TYPE，绝不静默覆盖。
 * 4. 未知端口报错：查端口 / 校验连线时端口不存在抛 UNKNOWN_PORT，
 *    错误里带节点类型、端口 id、方向与该方向已知的全部端口，方便定位拼写错误。
 *
 * 注册表是不可变值：registerNode 返回新注册表，原注册表不变，
 * 因此同一份基线注册表可被多处安全共享、派生。
 */

export const NODE_REGISTRY_SCHEMA_VERSION = '1.0.0';

export const PORT_DIRECTIONS = Object.freeze(['input', 'output']);

/**
 * 常用端口数据类型。校验只要求 dataType 是非空字符串（新节点可引入新类型，
 * 不必改本文件）；连线兼容规则：两端类型相同，或任一端为 'any'。
 */
export const KNOWN_PORT_DATA_TYPES = Object.freeze([
  'any',
  'text',
  'image',
  'video',
  'audio',
  'script',
  'shot',
  'character',
  'scene',
  'prop',
  'style',
  'data',
]);

export const NODE_REGISTRY_ERROR_CODES = Object.freeze({
  INVALID_DEFINITION: 'INVALID_DEFINITION',
  DUPLICATE_NODE_TYPE: 'DUPLICATE_NODE_TYPE',
  UNKNOWN_NODE_TYPE: 'UNKNOWN_NODE_TYPE',
  UNKNOWN_PORT: 'UNKNOWN_PORT',
  PORT_DIRECTION_MISMATCH: 'PORT_DIRECTION_MISMATCH',
  PORT_TYPE_MISMATCH: 'PORT_TYPE_MISMATCH',
  INVALID_CONNECTION: 'INVALID_CONNECTION',
});

const DIRECTION_SET = new Set(PORT_DIRECTIONS);
const ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;

export class NodeRegistryError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'NodeRegistryError';
    this.code = code;
    this.details = deepFreeze(deepClone(details));
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => deepClone(item));
  const out = {};
  for (const key of Object.keys(value)) out[key] = deepClone(value[key]);
  return out;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function makeError(code, path, message, details = {}) {
  return { code, path, message, ...details };
}

/* ---------------------------------------------------------------------------
 * 声明规范化
 * ports 接受两种写法，统一成数组 [{ id, direction, dataType, required, multiple, label }]：
 *   ports: [{ id: 'image_in', direction: 'input', dataType: 'image' }]
 *   ports: { inputs: [{ id: 'image_in', dataType: 'image' }], outputs: [...] }
 * tools 接受字符串或 { id } 对象，统一成 [{ id }]。
 * render 至少声明 kind；component / width / height / aspectRatio 可选但类型须对。
 * ------------------------------------------------------------------------- */

function rawPortList(definition) {
  const ports = definition.ports;
  if (ports === undefined) return { list: [], errors: [] };
  if (Array.isArray(ports)) return { list: ports, errors: [] };
  if (isPlainObject(ports)) {
    const list = [];
    const errors = [];
    for (const [key, direction] of [['inputs', 'input'], ['outputs', 'output']]) {
      if (ports[key] === undefined) continue;
      if (!Array.isArray(ports[key])) {
        errors.push(makeError('INVALID_DEFINITION', `ports.${key}`, `ports.${key} 必须是数组`));
        continue;
      }
      for (const port of ports[key]) {
        list.push(isPlainObject(port) ? { direction, ...port } : port);
      }
    }
    for (const key of Object.keys(ports)) {
      if (key !== 'inputs' && key !== 'outputs') {
        errors.push(makeError('INVALID_DEFINITION', `ports.${key}`, `ports 只接受 inputs / outputs 两个键，未知键: ${key}`));
      }
    }
    return { list, errors };
  }
  return { list: [], errors: [makeError('INVALID_DEFINITION', 'ports', 'ports 必须是数组或 { inputs, outputs } 对象')] };
}

function validatePorts(definition, errors) {
  const { list, errors: shapeErrors } = rawPortList(definition);
  errors.push(...shapeErrors);
  const seen = new Map();
  const ports = [];
  list.forEach((raw, index) => {
    const path = `ports[${index}]`;
    if (!isPlainObject(raw)) {
      errors.push(makeError('INVALID_DEFINITION', path, '端口声明必须是对象'));
      return;
    }
    const id = cleanString(raw.id);
    const direction = cleanString(raw.direction);
    const dataType = cleanString(raw.dataType ?? raw.type);
    if (!ID_PATTERN.test(id)) {
      errors.push(makeError('INVALID_DEFINITION', `${path}.id`, `端口 id 必须以字母开头且只含字母/数字/_/-，收到: ${JSON.stringify(raw.id ?? null)}`));
    }
    if (!DIRECTION_SET.has(direction)) {
      errors.push(makeError('INVALID_DEFINITION', `${path}.direction`, `端口 direction 必须是 input 或 output，收到: ${JSON.stringify(raw.direction ?? null)}`));
    }
    if (!isNonEmptyString(dataType)) {
      errors.push(makeError('INVALID_DEFINITION', `${path}.dataType`, '端口必须声明 dataType（连线类型校验靠它）'));
    }
    for (const flag of ['required', 'multiple']) {
      if (raw[flag] !== undefined && typeof raw[flag] !== 'boolean') {
        errors.push(makeError('INVALID_DEFINITION', `${path}.${flag}`, `${flag} 必须是布尔值`));
      }
    }
    if (raw.label !== undefined && typeof raw.label !== 'string') {
      errors.push(makeError('INVALID_DEFINITION', `${path}.label`, 'label 必须是字符串'));
    }
    // 同一节点内端口 id 全局唯一（不分方向），连线时只凭 id 定位，不留歧义。
    if (id && seen.has(id)) {
      errors.push(makeError(
        'INVALID_DEFINITION',
        `${path}.id`,
        `端口 id 重复: ${id}（已在 ports[${seen.get(id)}] 声明）`,
        { portId: id },
      ));
    } else if (id) {
      seen.set(id, index);
    }
    ports.push({
      id,
      direction,
      dataType,
      required: raw.required === true,
      multiple: raw.multiple === true,
      label: cleanString(raw.label) || id,
    });
  });
  return ports;
}

function validateTools(definition, errors) {
  if (definition.tools === undefined) return [];
  if (!Array.isArray(definition.tools)) {
    errors.push(makeError('INVALID_DEFINITION', 'tools', 'tools 必须是数组'));
    return [];
  }
  const seen = new Set();
  const tools = [];
  definition.tools.forEach((raw, index) => {
    const path = `tools[${index}]`;
    const id = typeof raw === 'string' ? cleanString(raw) : isPlainObject(raw) ? cleanString(raw.id ?? raw.name) : '';
    if (!ID_PATTERN.test(id)) {
      errors.push(makeError('INVALID_DEFINITION', path, `工具 id 必须以字母开头且只含字母/数字/_/-，收到: ${JSON.stringify(raw ?? null)}`));
      return;
    }
    if (seen.has(id)) {
      errors.push(makeError('INVALID_DEFINITION', path, `工具重复声明: ${id}`, { toolId: id }));
      return;
    }
    seen.add(id);
    tools.push(isPlainObject(raw) && isNonEmptyString(raw.label) ? { id, label: cleanString(raw.label) } : { id });
  });
  return tools;
}

function validateRender(definition, errors) {
  const render = definition.render;
  if (!isPlainObject(render)) {
    errors.push(makeError('INVALID_DEFINITION', 'render', '节点必须声明 render（渲染声明），boot 靠它挂载渲染器'));
    return null;
  }
  const kind = cleanString(render.kind);
  if (!ID_PATTERN.test(kind)) {
    errors.push(makeError('INVALID_DEFINITION', 'render.kind', `render.kind 必须是非空标识符，收到: ${JSON.stringify(render.kind ?? null)}`));
  }
  if (render.component !== undefined && !isNonEmptyString(render.component)) {
    errors.push(makeError('INVALID_DEFINITION', 'render.component', 'render.component 若声明必须是非空字符串'));
  }
  for (const dim of ['width', 'height']) {
    if (render[dim] !== undefined && !(typeof render[dim] === 'number' && Number.isFinite(render[dim]) && render[dim] > 0)) {
      errors.push(makeError('INVALID_DEFINITION', `render.${dim}`, `render.${dim} 必须是正数`));
    }
  }
  if (render.aspectRatio !== undefined && !isNonEmptyString(render.aspectRatio)
    && !(typeof render.aspectRatio === 'number' && render.aspectRatio > 0)) {
    errors.push(makeError('INVALID_DEFINITION', 'render.aspectRatio', 'render.aspectRatio 必须是正数或形如 "16:9" 的字符串'));
  }
  const normalized = { kind };
  if (isNonEmptyString(render.component)) normalized.component = cleanString(render.component);
  if (render.width !== undefined) normalized.width = render.width;
  if (render.height !== undefined) normalized.height = render.height;
  if (render.aspectRatio !== undefined) {
    normalized.aspectRatio = typeof render.aspectRatio === 'string' ? cleanString(render.aspectRatio) : render.aspectRatio;
  }
  return normalized;
}

/**
 * 校验一条节点声明（不抛错）。返回 { ok, errors, definition }，
 * definition 为规范化后的冻结声明，校验失败时为 null。
 */
export function validateNodeDefinition(definition) {
  const errors = [];
  if (!isPlainObject(definition)) {
    return deepFreeze({
      ok: false,
      errors: [makeError('INVALID_DEFINITION', '', '节点声明必须是对象')],
      definition: null,
    });
  }
  const type = cleanString(definition.type);
  if (!ID_PATTERN.test(type)) {
    errors.push(makeError('INVALID_DEFINITION', 'type', `节点 type 必须以字母开头且只含字母/数字/_/-，收到: ${JSON.stringify(definition.type ?? null)}`));
  }
  if (definition.label !== undefined && typeof definition.label !== 'string') {
    errors.push(makeError('INVALID_DEFINITION', 'label', 'label 必须是字符串'));
  }
  if (definition.category !== undefined && typeof definition.category !== 'string') {
    errors.push(makeError('INVALID_DEFINITION', 'category', 'category 必须是字符串'));
  }
  if (definition.version !== undefined && !isNonEmptyString(definition.version)
    && !(typeof definition.version === 'number' && Number.isFinite(definition.version))) {
    errors.push(makeError('INVALID_DEFINITION', 'version', 'version 必须是字符串或数字'));
  }
  const ports = validatePorts(definition, errors);
  const tools = validateTools(definition, errors);
  const render = validateRender(definition, errors);
  if (errors.length > 0) return deepFreeze({ ok: false, errors, definition: null });
  return deepFreeze({
    ok: true,
    errors: [],
    definition: {
      type,
      label: cleanString(definition.label) || type,
      category: cleanString(definition.category) || 'general',
      version: definition.version === undefined ? '1' : String(definition.version),
      ports,
      tools,
      render,
    },
  });
}

/** 规范化一条节点声明，非法即抛 INVALID_DEFINITION（errors 全量在 details 里）。 */
export function normalizeNodeDefinition(definition) {
  const result = validateNodeDefinition(definition);
  if (!result.ok) {
    throw new NodeRegistryError(
      NODE_REGISTRY_ERROR_CODES.INVALID_DEFINITION,
      `节点声明不合法: ${result.errors.map((e) => `${e.path || '(root)'} ${e.message}`).join('; ')}`,
      { errors: result.errors },
    );
  }
  return result.definition;
}

/* ---------------------------------------------------------------------------
 * 注册表本体：{ schemaVersion, order: [type...], definitions: { type: def } }
 * ------------------------------------------------------------------------- */

function emptyRegistry() {
  return deepFreeze({ schemaVersion: NODE_REGISTRY_SCHEMA_VERSION, order: [], definitions: {} });
}

function assertRegistry(registry) {
  if (!isPlainObject(registry) || !isPlainObject(registry.definitions) || !Array.isArray(registry.order)) {
    throw new NodeRegistryError(
      NODE_REGISTRY_ERROR_CODES.INVALID_DEFINITION,
      '注册表形状不合法：须由 createNodeRegistry / registerNode 产生',
      {},
    );
  }
}

/**
 * 注册一个新节点，返回新注册表（原表不变）。
 * 这是扩展节点的唯一入口：加声明即可，boot 无需改动。
 * 重复 type 抛 DUPLICATE_NODE_TYPE，声明非法抛 INVALID_DEFINITION。
 */
export function registerNode(registry, definition) {
  assertRegistry(registry);
  const normalized = normalizeNodeDefinition(definition);
  if (Object.prototype.hasOwnProperty.call(registry.definitions, normalized.type)) {
    throw new NodeRegistryError(
      NODE_REGISTRY_ERROR_CODES.DUPLICATE_NODE_TYPE,
      `节点类型重复注册: ${normalized.type}（已注册版本 ${registry.definitions[normalized.type].version}，拒绝覆盖）`,
      { nodeType: normalized.type, existingVersion: registry.definitions[normalized.type].version },
    );
  }
  return deepFreeze({
    schemaVersion: NODE_REGISTRY_SCHEMA_VERSION,
    order: [...registry.order, normalized.type],
    definitions: { ...registry.definitions, [normalized.type]: normalized },
  });
}

/** 批量注册（任一条重复/非法整批抛错，不产生半成品注册表）。 */
export function registerNodes(registry, definitions) {
  if (!Array.isArray(definitions)) {
    throw new NodeRegistryError(NODE_REGISTRY_ERROR_CODES.INVALID_DEFINITION, 'registerNodes 需要声明数组', {});
  }
  return definitions.reduce((reg, def) => registerNode(reg, def), registry);
}

/** 从声明数组建注册表（boot 启动时把全部节点声明喂进来即可）。 */
export function createNodeRegistry(definitions = []) {
  return registerNodes(emptyRegistry(), definitions);
}

/**
 * 校验一份（可能来自反序列化/外部配置的）注册表整体是否自洽：
 * order 与 definitions 对齐、每条声明重新校验通过、key 与声明 type 一致。
 */
export function validateRegistry(registry) {
  const errors = [];
  if (!isPlainObject(registry) || !isPlainObject(registry.definitions) || !Array.isArray(registry.order)) {
    return deepFreeze({ ok: false, errors: [makeError('INVALID_DEFINITION', '', '注册表形状不合法')] });
  }
  const seen = new Set();
  for (const type of registry.order) {
    if (seen.has(type)) errors.push(makeError('DUPLICATE_NODE_TYPE', 'order', `order 中节点类型重复: ${type}`, { nodeType: type }));
    seen.add(type);
    if (!Object.prototype.hasOwnProperty.call(registry.definitions, type)) {
      errors.push(makeError('UNKNOWN_NODE_TYPE', 'order', `order 引用了未注册的节点类型: ${type}`, { nodeType: type }));
    }
  }
  for (const [type, definition] of Object.entries(registry.definitions)) {
    if (!seen.has(type)) errors.push(makeError('INVALID_DEFINITION', `definitions.${type}`, `definitions.${type} 不在 order 中`));
    const result = validateNodeDefinition(definition);
    if (!result.ok) {
      for (const e of result.errors) errors.push({ ...e, path: `definitions.${type}.${e.path}` });
    } else if (result.definition.type !== type) {
      errors.push(makeError('INVALID_DEFINITION', `definitions.${type}.type`, `注册 key ${type} 与声明 type ${result.definition.type} 不一致`));
    }
  }
  return deepFreeze({ ok: errors.length === 0, errors });
}

export function hasNodeType(registry, type) {
  assertRegistry(registry);
  return Object.prototype.hasOwnProperty.call(registry.definitions, cleanString(type));
}

export function listNodeTypes(registry) {
  assertRegistry(registry);
  return Object.freeze([...registry.order]);
}

export function listNodeDefinitions(registry) {
  assertRegistry(registry);
  return Object.freeze(registry.order.map((type) => registry.definitions[type]));
}

/** 取节点声明；未知类型抛 UNKNOWN_NODE_TYPE 并列出已注册类型。 */
export function getNodeDefinition(registry, type) {
  assertRegistry(registry);
  const key = cleanString(type);
  if (!Object.prototype.hasOwnProperty.call(registry.definitions, key)) {
    throw new NodeRegistryError(
      NODE_REGISTRY_ERROR_CODES.UNKNOWN_NODE_TYPE,
      `未知节点类型: ${key || '(空)'}（已注册: ${registry.order.join(', ') || '无'}）`,
      { nodeType: key, knownTypes: [...registry.order] },
    );
  }
  return registry.definitions[key];
}

export function getRenderDeclaration(registry, type) {
  return getNodeDefinition(registry, type).render;
}

export function getNodeTools(registry, type) {
  return getNodeDefinition(registry, type).tools;
}

/** 注册表内全部工具 id（去重、按注册顺序），boot 据此挂载工具面。 */
export function listTools(registry) {
  assertRegistry(registry);
  const seen = new Set();
  const tools = [];
  for (const type of registry.order) {
    for (const tool of registry.definitions[type].tools) {
      if (!seen.has(tool.id)) {
        seen.add(tool.id);
        tools.push(tool.id);
      }
    }
  }
  return Object.freeze(tools);
}

/**
 * boot 清单：boot 只消费这一份数据逐项挂载，
 * 新增节点类型只多一条声明、清单自动多一项，boot 代码零改动。
 */
export function buildBootManifest(registry) {
  assertRegistry(registry);
  return deepFreeze({
    schemaVersion: NODE_REGISTRY_SCHEMA_VERSION,
    nodeTypes: registry.order.map((type) => {
      const def = registry.definitions[type];
      return {
        type: def.type,
        label: def.label,
        category: def.category,
        version: def.version,
        inputs: def.ports.filter((p) => p.direction === 'input').map((p) => p.id),
        outputs: def.ports.filter((p) => p.direction === 'output').map((p) => p.id),
        tools: def.tools.map((t) => t.id),
        render: def.render,
      };
    }),
    tools: listTools(registry),
  });
}

/* ---------------------------------------------------------------------------
 * 端口查询与连线校验
 * ------------------------------------------------------------------------- */

export function listPorts(registry, type, direction = null) {
  const def = getNodeDefinition(registry, type);
  if (direction === null) return def.ports;
  if (!DIRECTION_SET.has(direction)) {
    throw new NodeRegistryError(
      NODE_REGISTRY_ERROR_CODES.INVALID_DEFINITION,
      `direction 必须是 input 或 output，收到: ${JSON.stringify(direction)}`,
      { direction },
    );
  }
  return Object.freeze(def.ports.filter((p) => p.direction === direction));
}

export function hasPort(registry, type, portId) {
  if (!hasNodeType(registry, type)) return false;
  return registry.definitions[cleanString(type)].ports.some((p) => p.id === cleanString(portId));
}

/**
 * 取端口声明；未知端口抛 UNKNOWN_PORT，
 * details 带该节点全部已知端口（分方向），拼写错误一眼可定位。
 */
export function getPort(registry, type, portId) {
  const def = getNodeDefinition(registry, type);
  const id = cleanString(portId);
  const port = def.ports.find((p) => p.id === id);
  if (!port) {
    const knownPorts = {
      input: def.ports.filter((p) => p.direction === 'input').map((p) => p.id),
      output: def.ports.filter((p) => p.direction === 'output').map((p) => p.id),
    };
    throw new NodeRegistryError(
      NODE_REGISTRY_ERROR_CODES.UNKNOWN_PORT,
      `节点 ${def.type} 没有端口: ${id || '(空)'}（已知输入: ${knownPorts.input.join(', ') || '无'}；已知输出: ${knownPorts.output.join(', ') || '无'}）`,
      { nodeType: def.type, portId: id, knownPorts },
    );
  }
  return port;
}

function portTypesCompatible(sourceType, targetType) {
  return sourceType === targetType || sourceType === 'any' || targetType === 'any';
}

/**
 * 校验一条连线（不抛错）：源必须是 output、目标必须是 input、dataType 兼容。
 * 未知节点/未知端口同样以 errors 返回（code 与抛错版一致），便于 UI 批量展示。
 * 入参接受 { sourceType, sourcePort, targetType, targetPort }，
 * 也接受画布边的 { source: { type, port }, target: { type, port } }。
 */
export function validateConnection(registry, connection) {
  assertRegistry(registry);
  const errors = [];
  if (!isPlainObject(connection)) {
    return deepFreeze({ ok: false, errors: [makeError('INVALID_CONNECTION', '', '连线必须是对象')] });
  }
  const sourceType = cleanString(connection.sourceType ?? connection.source?.type);
  const sourcePortId = cleanString(connection.sourcePort ?? connection.source?.port ?? connection.sourceHandle);
  const targetType = cleanString(connection.targetType ?? connection.target?.type);
  const targetPortId = cleanString(connection.targetPort ?? connection.target?.port ?? connection.targetHandle);

  const resolve = (nodeType, portId, wantDirection, side) => {
    if (!hasNodeType(registry, nodeType)) {
      errors.push(makeError('UNKNOWN_NODE_TYPE', `${side}Type`, `未知节点类型: ${nodeType || '(空)'}`, { nodeType, knownTypes: [...registry.order] }));
      return null;
    }
    const def = registry.definitions[nodeType];
    const port = def.ports.find((p) => p.id === portId);
    if (!port) {
      errors.push(makeError('UNKNOWN_PORT', `${side}Port`, `节点 ${nodeType} 没有端口: ${portId || '(空)'}`, {
        nodeType,
        portId,
        knownPorts: {
          input: def.ports.filter((p) => p.direction === 'input').map((p) => p.id),
          output: def.ports.filter((p) => p.direction === 'output').map((p) => p.id),
        },
      }));
      return null;
    }
    if (port.direction !== wantDirection) {
      errors.push(makeError('PORT_DIRECTION_MISMATCH', `${side}Port`,
        `端口 ${nodeType}.${portId} 是 ${port.direction}，连线${side === 'source' ? '源' : '目标'}需要 ${wantDirection}`,
        { nodeType, portId, direction: port.direction, expectedDirection: wantDirection }));
      return null;
    }
    return port;
  };

  const sourcePort = resolve(sourceType, sourcePortId, 'output', 'source');
  const targetPort = resolve(targetType, targetPortId, 'input', 'target');
  if (sourcePort && targetPort && !portTypesCompatible(sourcePort.dataType, targetPort.dataType)) {
    errors.push(makeError('PORT_TYPE_MISMATCH', 'targetPort',
      `端口类型不兼容: ${sourceType}.${sourcePortId} 是 ${sourcePort.dataType}，${targetType}.${targetPortId} 需要 ${targetPort.dataType}`,
      { sourceDataType: sourcePort.dataType, targetDataType: targetPort.dataType }));
  }
  return deepFreeze({
    ok: errors.length === 0,
    errors,
    connection: errors.length === 0
      ? { sourceType, sourcePort: sourcePortId, targetType, targetPort: targetPortId, dataType: sourcePort.dataType }
      : null,
  });
}

/** validateConnection 的抛错版：非法连线抛第一个错误（code/details 同上）。 */
export function assertConnection(registry, connection) {
  const result = validateConnection(registry, connection);
  if (!result.ok) {
    const first = result.errors[0];
    throw new NodeRegistryError(first.code, first.message, { errors: result.errors, ...first });
  }
  return result.connection;
}
