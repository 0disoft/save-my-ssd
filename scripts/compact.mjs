import { parseSync, Visitor } from 'rolldown/utils';

// Share repeated property strings, preserving their actual spelling (DOM,
// extension APIs and persisted records). executeScript functions are copied
// without their enclosing module, so each needs its own constant pool.
export function compact(code) {
  const { program, errors } = parseSync('chunk.js', code);
  if (errors.length) throw errors[0];
  // Keep calls checked by the package audit directly visible.
  const reserved = new Set(['func','fetch','XMLHttpRequest','WebSocket','EventSource','sendBeacon','eval','importScripts']);
  const used = new Set(), injected = new Set(), members = [];
  function literal(n, key) {
    // Limit replacements to simple values. Exclude object keys, directives,
    // tagged templates, module specifiers and adjacent identifier tokens.
    if (key && '([,:=!?&|+>'.includes(code[n.start-1]) && !/^\s*:/.test(code.slice(n.end,n.end+16)) &&
        /^[A-Za-z][a-zA-Z0-9:.-]{3,}$/.test(key) && !reserved.has(key))
      members.push({ start:n.start, end:n.end, property:{ name:key }, literal:true });
  }
  new Visitor({
    Identifier(n) { used.add(n.name); },
    Property(n) {
      // Keep the variable for shorthand keys, including destructuring defaults.
      if (!n.computed && !n.method && n.kind === 'init' &&
          n.key.type === 'Identifier' && n.key.name.length >= 4 &&
          n.key.name !== '__proto__' && !reserved.has(n.key.name))
        members.push({ start:n.key.start, end:n.key.end, property:n.key, field:true, shorthand:n.shorthand });
      if (n.key.name !== 'func') return;
      if (n.value.type !== 'Identifier') throw Error('Expected a named injection function');
      injected.add(n.value.name);
    },
    Literal(n) {
      if (typeof n.value === 'string') literal(n, n.value);
    },
    TemplateLiteral(n) {
      if (!n.expressions.length) literal(n, n.quasis[0].value.cooked);
    },
    MemberExpression(n) {
      if (!n.computed && n.property.type === 'Identifier' && n.property.name.length >= 4 && !reserved.has(n.property.name)) members.push(n);
    },
  }).visit(program);
  const scopes = program.body.filter(n => n.type === 'FunctionDeclaration' && injected.has(n.id.name));
  if (scopes.length !== injected.size) throw Error('Injection must be a local declaration');
  const edits = [];
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  for (const scope of [...scopes, program]) {
    const groups = new Map();
    for (const node of members) {
      if ((scopes.find(f => f.start <= node.start && node.end <= f.end) ?? program) !== scope) continue;
      const key = node.property.name;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(node);
    }
    const defs = [], names = [], keys = [];
    let i = 0;
    for (const [key, nodes] of [...groups].sort((a,b) => b[1].length - a[1].length)) {
      let name;
      do {
        name = (i < 52 ? '' : i < 104 ? '$' : '_') + alphabet[i++ % 52];
      } while (used.has(name) && i < 156);
      if (used.has(name)) break;
      const definition = name + '=' + JSON.stringify(key);
      const saving = nodes.reduce((n, m) => n + key.length - name.length - (m.literal ? -2 : m.optional || m.field ? 2 : 1), 0);
      if (saving <= definition.length - 1) { i--; continue; }
      defs.push(definition); names.push(name); keys.push(key);
      for (const m of nodes) {
        if (m.shorthand) { edits.push([m.start,m.end,'['+name+']: '+key]); continue; }
        if (m.literal) { edits.push([m.start, m.end, name]); continue; }
        const start = m.property.start - (m.optional || m.field ? 0 : 1);
        if (!m.optional && !m.field && code[start] !== '.') throw Error('Unexpected member syntax');
        edits.push([start, m.end, '[' + name + ']']);
      }
    }
    if (defs.length) {
      const body = scope === program ? program : scope.body;
      const at = body.body.find(n => !n.directive)?.start ?? (scope === program ? 0 : scope.body.start + 1);
      const plain = 'const ' + defs.join(',') + ';';
      const group = 'const ['+names.join(',')+']='+JSON.stringify(keys.join(' '))+".split(' ');";
      edits.push([at, at, group.length < plain.length ? group : plain]);
    }
  }
  for (const [start, end, value] of edits.sort((a,b) => b[0] - a[0]))
    code = code.slice(0,start) + value + code.slice(end);
  return code;
}
