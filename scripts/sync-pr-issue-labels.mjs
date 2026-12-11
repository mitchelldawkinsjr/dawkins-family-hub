import {execFileSync} from 'node:child_process';
const repo=process.env.REPO, n=Number(process.env.PR_NUMBER);
if(!repo || !Number.isSafeInteger(n)||n<1) throw Error('Invalid context');
const gh=(...args)=>execFileSync('gh',args,{encoding:'utf8'});
const pr=JSON.parse(gh('api','repos/'+repo+'/pulls/'+n));
if(pr.state!=='open'||pr.head.repo.full_name!==repo||pr.base.repo.full_name!==repo||pr.base.ref!==pr.base.repo.default_branch) process.exit(0);
for(const id of new Set([...String(pr.body||'').matchAll(/\b(?:fixes|closes|resolves)\s+#(\d+)\b/gi)].map(x=>Number(x[1])))){
 const issue=JSON.parse(gh('api','repos/'+repo+'/issues/'+id));
 if(issue.state!=='open'||issue.pull_request||!issue.labels.some(l=>l.name==='epic-managed')) continue;
 const marker='SEOS completion PR: #'+n;
 const old=issue.body||'';
 const body=/^SEOS completion PR: #\d+$/m.test(old)?old.replace(/^SEOS completion PR: #\d+$/m,marker):old.trimEnd()+'\n\n'+marker+'\n';
 if(body!==old) gh('issue','edit',String(id),'--repo',repo,'--body',body);
 gh('label','create','pr-opened','--repo',repo,'--color','1D76DB','--force');
 gh('issue','edit',String(id),'--repo',repo,'--add-label','pr-opened');
 if(issue.labels.some(l=>l.name==='agent-working')) gh('issue','edit',String(id),'--repo',repo,'--remove-label','agent-working');
}
