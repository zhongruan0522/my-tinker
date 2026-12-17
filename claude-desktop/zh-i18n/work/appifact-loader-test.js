#!/usr/bin/env node
// 用 Node 的 vm 运行 Artifact 编辑器 index.html 里的语言包加载脚本，核对语言清单里的每一种语言都能取到自己的语言包。
// 用法: node appifact-loader-test.js <index.html> <语言包目录>
// 加载脚本的约定（与浏览器里一致）：window.name 是 {lang} 的 JSON；语言清单一共有几种语言，<template id="appifact-catalogues">
// 里就有几个 <script>，第 i 个的 src 是第 i 种语言的语言包地址；脚本用 fetch 取它、按 JSON 解析，结果放进 window.__appifact_i18n.words。
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');

const [htmlPath, i18nDir] = process.argv.slice(2);
if (!htmlPath || !i18nDir) {
  console.error('用法: node appifact-loader-test.js <index.html> <语言包目录>');
  process.exit(2);
}
const html = fs.readFileSync(htmlPath, 'utf8');
const loaders = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).filter(s => s.includes('appifact-catalogues'));
if (loaders.length !== 1) {
  console.error('index.html 里取语言包的内联脚本应恰有 1 段，实际 ' + loaders.length);
  process.exit(1);
}
const catalogue = html.match(/<template id="appifact-catalogues">([\s\S]*?)<\/template>/);
const srcs = [...catalogue[1].matchAll(/<script src="([^"]+)"/g)].map(m => m[1]);

function load(lang) {
  const fetched = [];
  const window = { top: {} };
  window.name = JSON.stringify({ lang });
  const document = {
    getElementById: id => (id === 'appifact-catalogues' ? { content: { children: srcs.map(src => ({ getAttribute: () => src })) } } : null),
  };
  const fetch = url => {
    fetched.push(url);
    const file = path.join(i18nDir, path.basename(url));
    return Promise.resolve({
      ok: fs.existsSync(file),
      json: () => Promise.resolve(JSON.parse(fs.readFileSync(file, 'utf8'))),
    });
  };
  vm.runInNewContext(loaders[0], { window, document, fetch });
  return { state: window.__appifact_i18n, fetched };
}

(async () => {
  for (const src of srcs) {
    const lang = path.basename(src, '.js');
    const { state, fetched } = load(lang);
    if (!state || state.lang !== lang) throw new Error('语言 ' + lang + '：加载脚本没有选中它');
    const words = await state.words;
    const want = JSON.parse(fs.readFileSync(path.join(i18nDir, lang + '.js'), 'utf8'));
    if (JSON.stringify(words) !== JSON.stringify(want)) throw new Error('语言 ' + lang + '：取到的语言包与 ' + lang + '.js 不一致');
    console.log('  ' + lang + ' ← ' + fetched.join(', ') + '（' + Object.keys(words).length + ' 条）');
  }
  const { state } = load('zz-XX');
  if (state !== undefined) throw new Error('清单之外的语言不应设置 __appifact_i18n');
  console.log('加载脚本：' + srcs.length + ' 种语言各自取到自己的语言包，清单之外的语言不加载');
})().catch(e => {
  console.error('✗ ' + e.message);
  process.exit(1);
});
