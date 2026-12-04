'use strict';

/* ConceptMatrix 本地服务器：静态托管 + XML 数据读写，无第三方依赖 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const EXAMPLE_DIR = path.join(DATA_DIR, 'examples');
const HTML_FILE = path.join(ROOT, 'ConceptMatrix.html');
const PORT = Number(process.env.PORT || 3000);

const DEFAULT_LABELS = {
  workspace:'工作区', domainL1:'一级领域', domainL2:'二级领域', workItem:'工作项',
  dimensionGroup:'维度组', dimension:'全局维度', dimensionL1:'一级维度', dimensionL2:'二级维度', content:'需求内容'
};
const LABEL_KEYS = Object.keys(DEFAULT_LABELS);

/* ---------- XML 基础工具 ---------- */
function esc(s){
  return String(s == null ? '' : s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&apos;');
}
function unesc(s){
  return String(s == null ? '' : s)
    .replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"')
    .replace(/&apos;/g,"'").replace(/&amp;/g,'&');
}
function tag(name, attrs, inner){
  const a = Object.keys(attrs || {}).map(k => ' ' + k + '="' + esc(attrs[k]) + '"').join('');
  return inner == null ? '<' + name + a + '/>' : '<' + name + a + '>' + inner + '</' + name + '>';
}
function leaf(name, value, attrs){ return tag(name, attrs, esc(value)); }

function findTagEnd(s, start){
  let quote = null;
  for(let i = start + 1; i < s.length; i++){
    const c = s[i];
    if(quote){ if(c === quote) quote = null; continue; }
    if(c === '"' || c === "'"){ quote = c; continue; }
    if(c === '>') return i;
  }
  return -1;
}
function parseXml(xml){
  const root = {name:'#root', attrs:{}, children:[], text:''};
  const stack = [root];
  let i = 0;
  while(i < xml.length){
    if(xml.startsWith('<?', i)){
      const j = xml.indexOf('?>', i); i = j < 0 ? xml.length : j + 2; continue;
    }
    if(xml.startsWith('<!--', i)){
      const j = xml.indexOf('-->', i); i = j < 0 ? xml.length : j + 3; continue;
    }
    if(xml.startsWith('<![CDATA[', i)){
      const j = xml.indexOf(']]>', i);
      stack[stack.length - 1].text += xml.slice(i + 9, j < 0 ? xml.length : j);
      i = j < 0 ? xml.length : j + 3; continue;
    }
    if(xml.startsWith('</', i)){
      const j = xml.indexOf('>', i); i = j < 0 ? xml.length : j + 1;
      if(stack.length > 1) stack.pop(); continue;
    }
    if(xml[i] === '<'){
      const j = findTagEnd(xml, i);
      if(j < 0) break;
      let inner = xml.slice(i + 1, j);
      const selfClose = /\/\s*$/.test(inner);
      if(selfClose) inner = inner.replace(/\/\s*$/, '');
      const m = inner.match(/^([^\s/>]+)/);
      if(!m){ i = j + 1; continue; }
      const attrs = {};
      const re = /([^\s=/>]+)\s*=\s*(["'])([\s\S]*?)\2/g;
      let a;
      while((a = re.exec(inner))) attrs[a[1]] = unesc(a[3]);
      const node = {name:m[1], attrs, children:[], text:''};
      stack[stack.length - 1].children.push(node);
      if(!selfClose) stack.push(node);
      i = j + 1; continue;
    }
    const j = xml.indexOf('<', i), end = j < 0 ? xml.length : j;
    stack[stack.length - 1].text += unesc(xml.slice(i, end));
    i = end;
  }
  return root;
}
const kid = (node, name) => (node && node.children || []).find(c => c.name === name);
const kids = (node, name) => (node && node.children || []).filter(c => c.name === name);
const txt = (node, name) => { const c = kid(node, name); return c ? c.text : ''; };
const safeId = id => String(id || '').replace(/[^A-Za-z0-9_-]/g, '_');
function decl(){ return '<?xml version="1.0" encoding="UTF-8"?>\n'; }

/* ---------- 序列化：全局数据 ---------- */
function globalContent(state){
  let out = '  ' + leaf('activeWorkspaceId', state.activeWorkspaceId) + '\n';
  out += '  <workspaces>\n';
  state.workspaces.forEach(w => {
    out += '    <workspace id="' + esc(w.id) + '" name="' + esc(w.name) + '">\n      <labels>\n';
    LABEL_KEYS.forEach(k => { out += '        ' + leaf('label', (w.labels && w.labels[k]) || DEFAULT_LABELS[k], {key:k}) + '\n'; });
    out += '      </labels>\n    </workspace>\n';
  });
  out += '  </workspaces>\n  <dimensions>\n';
  state.dimensions.forEach(d => {
    out += '    ' + tag('dimension', {id:d.id, level:d.level, parentId:d.parentId || ''},
      leaf('name', d.name) + leaf('description', d.description || '')) + '\n';
  });
  out += '  </dimensions>\n  <dimensionGroups>\n';
  state.dimensionGroups.forEach(g => {
    out += '    <group id="' + esc(g.id) + '">\n';
    out += '      ' + leaf('name', g.name) + '\n      ' + leaf('description', g.description || '') + '\n';
    out += '      <dimensionIds>\n';
    (g.dimensionIds || []).forEach(id => { out += '        ' + leaf('id', id) + '\n'; });
    out += '      </dimensionIds>\n    </group>\n';
  });
  return out + '  </dimensionGroups>\n';
}
function workspaceContent(state, wsId){
  const domains = state.domains.filter(d => d.workspaceId === wsId);
  const cells = (state.cells && state.cells[wsId]) || {};
  let out = '  <domains>\n';
  const workItemXml = w => tag('workItem', {id:w.id},
    leaf('name', w.name) + leaf('description', w.description || '') +
    ((w.children && w.children.length) ? '<children>' + w.children.map(workItemXml).join('') + '</children>' : ''));
  domains.forEach(d => {
    out += '    <domain id="' + esc(d.id) + '">\n';
    out += '      ' + leaf('name', d.name) + '\n      ' + leaf('description', d.description || '') + '\n';
    out += '      <dimensionGroupIds>\n';
    (d.dimensionGroupIds || []).forEach(id => { out += '        ' + leaf('id', id) + '\n'; });
    out += '      </dimensionGroupIds>\n      <subdomains>\n';
    (d.subdomains || []).forEach(s => {
      out += '        <subdomain id="' + esc(s.id) + '">\n';
      out += '          ' + leaf('name', s.name) + '\n          ' + leaf('description', s.description || '') + '\n';
      out += '          <workItems>\n';
      (s.workItems || []).forEach(w => { out += '            ' + workItemXml(w) + '\n'; });
      out += '          </workItems>\n        </subdomain>\n';
    });
    out += '      </subdomains>\n    </domain>\n';
  });
  out += '  </domains>\n  <cells>\n';
  Object.keys(cells).forEach(did => Object.keys(cells[did] || {}).forEach(sid => Object.keys(cells[did][sid] || {}).forEach(iid => {
    Object.keys(cells[did][sid][iid] || {}).forEach(dimid => {
      const v = cells[did][sid][iid][dimid];
      if(typeof v === 'string' && v.length){
        out += '    ' + tag('cell', {domainId:did, subdomainId:sid, workItemId:iid, dimensionId:dimid}, esc(v)) + '\n';
      }
    });
  })));
  return out + '  </cells>\n';
}
function globalXml(state){ return decl() + '<conceptMatrix version="2" kind="global">\n' + globalContent(state) + '</conceptMatrix>\n'; }
function workspaceXml(state, wsId){ return decl() + '<workspaceData id="' + esc(wsId) + '">\n' + workspaceContent(state, wsId) + '</workspaceData>\n'; }
function combinedXml(state){
  let out = decl() + '<conceptMatrixBackup version="2">\n  <global>\n' + globalContent(state) + '  </global>\n  <workspaces>\n';
  state.workspaces.forEach(w => {
    out += '    <workspaceData id="' + esc(w.id) + '">\n' + workspaceContent(state, w.id) + '    </workspaceData>\n';
  });
  return out + '  </workspaces>\n</conceptMatrixBackup>\n';
}

/* ---------- 反序列化 ---------- */
function parseGlobal(node){
  const workspaces = kids(kid(node, 'workspaces'), 'workspace').map(w => {
    const labels = {};
    const ls = kid(w, 'labels');
    if(ls) kids(ls, 'label').forEach(l => { if(l.attrs.key) labels[l.attrs.key] = l.text; });
    return {id:w.attrs.id || '', name:w.attrs.name || '', labels};
  });
  const dimensions = kids(kid(node, 'dimensions'), 'dimension').map(d => ({
    id:d.attrs.id || '', name:txt(d, 'name'), description:txt(d, 'description'),
    level:d.attrs.level === '2' ? 2 : 1, parentId:d.attrs.level === '2' ? (d.attrs.parentId || '') : null
  }));
  const dimensionGroups = kids(kid(node, 'dimensionGroups'), 'group').map(g => ({
    id:g.attrs.id || '', name:txt(g, 'name'), description:txt(g, 'description'),
    dimensionIds:kids(kid(g, 'dimensionIds'), 'id').map(x => x.text)
  }));
  return {version:2, workspaces, activeWorkspaceId:txt(node, 'activeWorkspaceId'), dimensions, dimensionGroups};
}
function parseWorkspace(node){
  const workItems = list => kids(list, 'workItem').map(w => ({
    id:w.attrs.id || '', name:txt(w, 'name'), description:txt(w, 'description'),
    children:parseWorkItemChildren(kid(w, 'children'))
  }));
  function parseWorkItemChildren(list){ return list ? workItems(list) : []; }
  const domains = kids(kid(node, 'domains'), 'domain').map(d => ({
    id:d.attrs.id || '', name:txt(d, 'name'), description:txt(d, 'description'),
    workspaceId:node.attrs.id || '',
    dimensionGroupIds:kids(kid(d, 'dimensionGroupIds'), 'id').map(x => x.text),
    subdomains:kids(kid(d, 'subdomains'), 'subdomain').map(s => ({
      id:s.attrs.id || '', name:txt(s, 'name'), description:txt(s, 'description'),
      workItems:workItems(kid(s, 'workItems'))
    }))
  }));
  const cells = {};
  kids(kid(node, 'cells'), 'cell').forEach(c => {
    const a = c.attrs;
    if(!a.domainId || !a.subdomainId || !a.workItemId || !a.dimensionId || !c.text) return;
    if(!cells[a.domainId]) cells[a.domainId] = {};
    if(!cells[a.domainId][a.subdomainId]) cells[a.domainId][a.subdomainId] = {};
    if(!cells[a.domainId][a.subdomainId][a.workItemId]) cells[a.domainId][a.subdomainId][a.workItemId] = {};
    cells[a.domainId][a.subdomainId][a.workItemId][a.dimensionId] = c.text;
  });
  return {id:node.attrs.id || '', domains, cells};
}
function stateFromXml(xml){
  const doc = parseXml(xml);
  const backup = kid(doc, 'conceptMatrixBackup');
  if(backup){
    const base = parseGlobal(kid(backup, 'global'));
    base.domains = []; base.cells = {};
    kids(kid(backup, 'workspaces'), 'workspaceData').forEach(node => {
      const w = parseWorkspace(node);
      base.domains.push(...w.domains);
      base.cells[w.id] = w.cells;
    });
    return base;
  }
  const g = kid(doc, 'conceptMatrix');
  if(!g) throw new Error('XML 根节点不是 conceptMatrix 或 conceptMatrixBackup');
  const base = parseGlobal(g);
  base.domains = []; base.cells = {};
  fs.readdirSync(DATA_DIR).filter(f => /^workspace_.*\.xml$/.test(f)).forEach(f => {
    const doc2 = parseXml(fs.readFileSync(path.join(DATA_DIR, f), 'utf8'));
    const node = kid(doc2, 'workspaceData');
    if(!node) return;
    const w = parseWorkspace(node);
    base.domains.push(...w.domains);
    base.cells[w.id] = w.cells;
  });
  return base;
}

/* ---------- 文件读写 ---------- */
function ensureData(){
  if(!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, {recursive:true});
  if(fs.existsSync(path.join(DATA_DIR, 'global.xml'))) return;
  if(fs.existsSync(EXAMPLE_DIR)){
    fs.readdirSync(EXAMPLE_DIR).filter(f => f.endsWith('.xml')).forEach(f => {
      fs.copyFileSync(path.join(EXAMPLE_DIR, f), path.join(DATA_DIR, f));
    });
  }
}
function writeFiles(state){
  ensureData();
  fs.writeFileSync(path.join(DATA_DIR, 'global.xml'), globalXml(state), 'utf8');
  fs.readdirSync(DATA_DIR).filter(f => /^workspace_.*\.xml$/.test(f)).forEach(f => fs.unlinkSync(path.join(DATA_DIR, f)));
  state.workspaces.forEach(w => {
    fs.writeFileSync(path.join(DATA_DIR, 'workspace_' + safeId(w.id) + '.xml'), workspaceXml(state, w.id), 'utf8');
  });
  return fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.xml'));
}
function readFiles(){
  ensureData();
  if(!fs.existsSync(path.join(DATA_DIR, 'global.xml'))) return null;
  return stateFromXml(fs.readFileSync(path.join(DATA_DIR, 'global.xml'), 'utf8'));
}
function resetData(){
  if(!fs.existsSync(EXAMPLE_DIR)) throw new Error('缺少 data/examples 示例数据');
  fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.xml')).forEach(f => fs.unlinkSync(path.join(DATA_DIR, f)));
  fs.readdirSync(EXAMPLE_DIR).filter(f => f.endsWith('.xml')).forEach(f => {
    fs.copyFileSync(path.join(EXAMPLE_DIR, f), path.join(DATA_DIR, f));
  });
  return readFiles();
}

/* ---------- HTTP ---------- */
function send(res, code, body, type){
  res.writeHead(code, {'Content-Type':type || 'application/json; charset=utf-8', 'Cache-Control':'no-store'});
  res.end(body);
}
function json(res, code, obj){ send(res, code, JSON.stringify(obj)); }
function readBody(req){
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
let writeQueue = Promise.resolve();
function queuedWrite(state){
  const job = writeQueue.then(() => writeFiles(state));
  writeQueue = job.catch(() => {});
  return job;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try{
    if(url.pathname === '/' || url.pathname === '/ConceptMatrix.html'){
      if(!fs.existsSync(HTML_FILE)) return json(res, 404, {ok:false, error:'缺少 ConceptMatrix.html'});
      return send(res, 200, fs.readFileSync(HTML_FILE), 'text/html; charset=utf-8');
    }
    if(url.pathname === '/api/state' && req.method === 'GET'){
      const st = readFiles();
      return json(res, 200, st ? {ok:true, state:st} : {ok:false, error:'尚无数据'});
    }
    if(url.pathname === '/api/state' && req.method === 'POST'){
      const data = JSON.parse(await readBody(req));
      if(!data || !Array.isArray(data.workspaces)) return json(res, 400, {ok:false, error:'数据结构无效'});
      const files = await queuedWrite(data);
      return json(res, 200, {ok:true, files});
    }
    if(url.pathname === '/api/export' && req.method === 'GET'){
      const st = readFiles();
      if(!st) return json(res, 404, {ok:false, error:'尚无数据'});
      const d = new Date();
      const stamp = d.getFullYear() + String(d.getMonth()+1).padStart(2,'0') + String(d.getDate()).padStart(2,'0');
      res.writeHead(200, {
        'Content-Type':'application/xml; charset=utf-8',
        'Content-Disposition':'attachment; filename="ConceptMatrix-' + stamp + '.xml"',
        'Cache-Control':'no-store'
      });
      return res.end(combinedXml(st));
    }
    if(url.pathname === '/api/import' && req.method === 'POST'){
      const raw = await readBody(req);
      const st = stateFromXml(raw);
      if(!st.workspaces.length) return json(res, 400, {ok:false, error:'未发现有效工作区'});
      const files = await queuedWrite(st);
      return json(res, 200, {ok:true, state:st, files});
    }
    if(url.pathname === '/api/reset' && req.method === 'POST'){
      const st = resetData();
      return json(res, 200, {ok:true, state:st});
    }
    return json(res, 404, {ok:false, error:'未找到接口'});
  }catch(e){
    return json(res, 500, {ok:false, error:e.message || String(e)});
  }
});

ensureData();
if(require.main === module){
  server.listen(PORT, () => {
    console.log('ConceptMatrix 已启动：http://localhost:' + PORT);
    console.log('数据目录：' + DATA_DIR);
  });
}
module.exports = {server, PORT, parseXml, stateFromXml, globalXml, workspaceXml, combinedXml, readFiles, writeFiles, resetData};
