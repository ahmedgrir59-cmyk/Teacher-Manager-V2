const fs=require('fs'),path=require('path');
let ts;
try { ts=require('typescript'); }
catch {
  const fallback='/opt/nvm/versions/node/v22.16.0/lib/node_modules/typescript/lib/typescript.js';
  if (!fs.existsSync(fallback)) {
    console.error('ERROR TypeScript compiler is unavailable. Run npm install first.');
    process.exit(2);
  }
  ts=require(fallback);
}
const root=process.cwd();let bad=[];
function walk(d){for(const n of fs.readdirSync(d)){const f=path.join(d,n);const st=fs.statSync(f);if(st.isDirectory()){if(!['node_modules','dist','evidence','target'].includes(n))walk(f)}else if(/\.tsx?$/.test(n)){const src=fs.readFileSync(f,'utf8');const r=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.NodeNext,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true,fileName:f});for(const diag of r.diagnostics||[]){if(diag.category===ts.DiagnosticCategory.Error)bad.push([path.relative(root,f),ts.flattenDiagnosticMessageText(diag.messageText,' ')])}}}}
walk(root);
if(bad.length){for(const b of bad)console.log('ERROR',...b);process.exit(1)}
console.log('TYPESCRIPT_SYNTAX_TRANSPILATION PASS');
