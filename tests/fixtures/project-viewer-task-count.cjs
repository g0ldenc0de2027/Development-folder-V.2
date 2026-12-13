const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const test = html => {
  const full = /<script nonce="\{\{CSP_NONCE\}\}">([\s\S]+)<\/script>/.exec(html)?.[1];
  assert(full, 'viewer inline script exists');
  new vm.Script(full);
  const source = /const taskCountForms =[\s\S]+?(?=function render\(\) \{)/.exec(full)?.[0];
  assert(source, 'formatter exists');
  const context = vm.createContext({uiLocale: () => 'en'});
  vm.runInContext(source, context, {timeout: 1000});
  const count = (locale, n) => { context.uiLocale = () => locale; return context.formatTaskCount(n); };
  for (const [locale, n, expected] of [
    ['en',0,'0 tasks'],['en',1,'1 task'],['en',2,'2 tasks'],
    ['ru',1,'1 задача'],['ru',2,'2 задачи'],['ru',5,'5 задач'],['ru',11,'11 задач'],['ru',21,'21 задача'],['ru',22,'22 задачи'],
    ['es',1,'1 tarea'],['es',2,'2 tareas'],['fr',0,'0 tâche'],['fr',2,'2 tâches'],
    ['zh-Hans',8,'8项任务'],['hi',2,'2 कार्य'],['bn',2,'২ কাজ'],
    ['ar',2,new Intl.NumberFormat('ar').format(2)+' مهمتان'],['ar',3,new Intl.NumberFormat('ar').format(3)+' مهام'],
    ['pt-BR',2,'2 tarefas'],['de',1,'1 Aufgabe'],['de',2,'2 Aufgaben'],
    ['bogus',5,'5 задач'],['en',1000,'1,000 tasks'],
    ['ru',0,'0 задач'],['en',11,'11 tasks'],['en',21,'21 tasks']
  ]) assert.equal(count(locale,n), expected, locale+':'+n);
  console.log('PASS: script parses; 26 localized count cases including en/ru locale switches');
};
if (!process.argv[2]) throw new Error('Usage: node tests/fixtures/project-viewer-task-count.cjs scripts/project-viewer.html');
test(fs.readFileSync(process.argv[2], 'utf8'));
