/**
 * Reject ambiguous JSON object keys (including escaped aliases) and bound
 * nesting. JSON.parse validates the grammar; the linear lexical scan then
 * compares decoded keys only within their own object scope.
 */
export function parseStrictJson(line:string):unknown{
  const value:unknown=JSON.parse(line);
  const scopes:(Set<string>|null)[]=[];
  for(let i=0;i<line.length;i++){
    const c=line[i];
    if(c==='{'||c==='['){
      if(scopes.length>=128)throw Error('JSON nesting limit');
      scopes.push(c==='{'?new Set<string>():null);
    }else if(c==='}'||c===']'){
      scopes.pop();
    }else if(c==='"'){
      const start=i;
      for(i++;i<line.length;i++){
        if(line[i]==='\\'){i++;continue;}
        if(line[i]==='"')break;
      }
      let j=i+1;
      while(line[j]===' '||line[j]==='\t'||line[j]==='\r'||line[j]==='\n')j++;
      if(line[j]!==':')continue;
      const scope=scopes.at(-1),key:unknown=JSON.parse(line.slice(start,i+1));
      if(!scope||typeof key!=='string'||scope.has(key))throw Error('Duplicate JSON object key');
      scope.add(key);
    }
  }
  return value;
}
