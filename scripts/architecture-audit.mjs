/** Static TypeScript module graph. Does not resolve computed dynamic imports. */
import ts from 'typescript';
import {readdirSync,readFileSync} from 'node:fs';
import {join,resolve,relative,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const posix=p=>p.replaceAll('\\','/');
const layer=p=>p.includes('/')?p.split('/')[0]:'facade';
export function stronglyConnected(nodes,edges){
 const adj=new Map(nodes.map(n=>[n,[]]));
 for(const e of edges)adj.get(e.from)?.push(e.to);
 let index=0;const indices=new Map(),low=new Map(),stack=[],active=new Set(),groups=[];
 function visit(n){
  indices.set(n,index);low.set(n,index++);stack.push(n);active.add(n);
  for(const m of adj.get(n)??[]){
   if(!indices.has(m)){visit(m);low.set(n,Math.min(low.get(n),low.get(m)));}
   else if(active.has(m))low.set(n,Math.min(low.get(n),indices.get(m)));
  }
  if(low.get(n)===indices.get(n)){const g=[];let m;do{m=stack.pop();active.delete(m);g.push(m);}while(m!==n);if(g.length>1||(adj.get(n)??[]).includes(n))groups.push(g.sort());}
 }
 for(const n of nodes)if(!indices.has(n))visit(n);
 return groups.sort((a,b)=>a[0].localeCompare(b[0]));
}
export function auditArchitecture(root){
 const sourceRoot=join(root,'src'),files=[];
 function walk(d){for(const e of readdirSync(d,{withFileTypes:true})){const p=join(d,e.name);if(e.isDirectory())walk(p);else if(e.isFile()&&p.endsWith('.ts')&&!p.endsWith('.d.ts'))files.push(p);}}
 walk(sourceRoot);files.sort();
 const ids=files.map(p=>posix(relative(sourceRoot,p))),known=new Set(ids),edges=[],unresolved=[],computed=[];
 const forbidden=(a,b)=>a==='shared'&&b!=='shared'||a==='domain'&&!['domain','shared'].includes(b)||a==='infrastructure'&&['application','interfaces'].includes(b)||a==='application'&&b==='interfaces';
 for(const f of files){
  const from=posix(relative(sourceRoot,f)),source=ts.createSourceFile(f,readFileSync(f,'utf8'),ts.ScriptTarget.Latest,true);
  function add(spec,typeOnly,node){
   if(!spec.startsWith('.'))return;
   const raw=resolve(dirname(f),spec),candidates=[raw.replace(/\.js$/,'.ts'),raw,raw+'.ts',join(raw,'index.ts')];
   const target=candidates.map(p=>posix(relative(sourceRoot,p))).find(p=>known.has(p));
   const line=source.getLineAndCharacterOfPosition(node.getStart(source)).line+1;
   if(!target){unresolved.push({from,spec,line,typeOnly});return;}
   edges.push({from,to:target,typeOnly,line,forbidden:forbidden(layer(from),layer(target))});
  }
  function visit(n){
   if(ts.isImportDeclaration(n)&&ts.isStringLiteralLike(n.moduleSpecifier)){
    const c=n.importClause,b=c?.namedBindings;
    const typeOnly=!!(c?.isTypeOnly||c&&!c.name&&b&&ts.isNamedImports(b)&&b.elements.length&&b.elements.every(e=>e.isTypeOnly));
    add(n.moduleSpecifier.text,typeOnly,n);
   }else if(ts.isExportDeclaration(n)&&n.moduleSpecifier&&ts.isStringLiteralLike(n.moduleSpecifier)){
    const c=n.exportClause;add(n.moduleSpecifier.text,!!(n.isTypeOnly||c&&ts.isNamedExports(c)&&c.elements.length&&c.elements.every(e=>e.isTypeOnly)),n);
   }else if(ts.isImportTypeNode(n)&&ts.isLiteralTypeNode(n.argument)&&ts.isStringLiteralLike(n.argument.literal)){
    add(n.argument.literal.text,true,n);
   }else if(ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword){
    if(n.arguments.length===1&&ts.isStringLiteralLike(n.arguments[0]))add(n.arguments[0].text,false,n);
    else computed.push({from,line:source.getLineAndCharacterOfPosition(n.getStart(source)).line+1});
   }
   ts.forEachChild(n,visit);
  }
  visit(source);
 }
 const unique=[...new Map(edges.map(e=>[JSON.stringify([e.from,e.to,e.typeOnly]),e])).values()];
 return {schemaVersion:1,files:ids.length,edges:unique.length,runtimeEdges:unique.filter(e=>!e.typeOnly).length,runtimeCycles:stronglyConnected(ids,unique.filter(e=>!e.typeOnly)),allCycles:stronglyConnected(ids,unique),violations:unique.filter(e=>e.forbidden),unresolved,computed};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
 console.log(JSON.stringify(auditArchitecture(root),null,2));
}
