import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const [repository, root, scenario] = process.argv.slice(2);
const { runBuild, lockArguments, spawnBuild } = await import(pathToFileURL(path.join(repository, 'deploy/build-release.mjs')).href);
const id = letter => 'sha256:' + letter.repeat(64);
const layer = letter => 'sha256:' + letter.repeat(64);
const images = new Map([
 [id('a'), {Id:id('a'),Parent:'',RepoTags:['node:test'],RepoDigests:[],RootFS:{Type:'layers',Layers:[layer('1')]}}],
 [id('b'), {Id:id('b'),Parent:id('a'),RepoTags:['learnharness-personal:stable'],RepoDigests:[],RootFS:{Type:'layers',Layers:[layer('1'),layer('2')]}}],
 [id('c'), {Id:id('c'),Parent:id('a'),RepoTags:[],RepoDigests:[],RootFS:{Type:'layers',Layers:[layer('1'),layer('3')]}}],
]);
const containers = [{Id:'f'.repeat(64),Image:id('b'),MountTypes:['bind']}];
if(scenario==='old-export-image-mount')containers[0].MountTypes=['image'];
const calls = []; let built=false; let inputHash=null; let receiptPath; let progressPersisted=false;
function run(args) {
 calls.push(args);
 if(args[0]==='info')return JSON.stringify(scenario==='daemon-switch'&&built?'daemon-other':'daemon-fixture');
 if(args[0]==='image'&&args[1]==='ls')return [...images.keys()].sort().join('\n')+'\n';
 if(args[0]==='container'&&args[1]==='ls')return containers.map(x=>x.Id).join('\n')+'\n';
 if(args[0]==='image'&&args[1]==='inspect')return JSON.stringify(args.slice(2).map(key=>images.get(key)));
 if(args[0]==='container'&&args[1]==='inspect')return containers.map(x=>JSON.stringify(x)).join('\n')+'\n';
 if(args[0]==='image'&&args[1]==='tag'){
  const file=path.join(path.dirname(receiptPath),'cleanup-progress.jsonl');
  progressPersisted=fs.existsSync(file)&&fs.readFileSync(file,'utf8').includes(args[3]);
  assert.equal(progressPersisted,true,'synchronous ownership receipt precedes tag');
  images.get(args[2]).RepoTags.push(args[3]);return '';
 }
 if(args[0]==='image'&&args[1]==='rm'){
  assert.equal(args[2],'--no-prune');assert.match(args[3],/^learnharness-build-cleanup\/[a-f0-9]{32}:temporary$/);
  const entry=[...images.values()].find(value=>value.RepoTags.includes(args[3]));assert.ok(entry);
  entry.RepoTags=entry.RepoTags.filter(value=>value!==args[3]);
  if(!entry.RepoTags.length&&!entry.RepoDigests.length)images.delete(entry.Id);
  return '';
 }
 throw Error('Unexpected fake Docker command');
}
const options={kind:scenario==='gateway'?'gateway':'app',release:'candidate',archive:path.join(root,'source.tar'),report:path.join(root,'source.json'),protect:[],exclusiveMaintenance:!['simulation','old-export','old-export-image-mount','incompatible','missing-helper'].includes(scenario)};
if(scenario==='protect-new')options.protect=[id('d')];
async function build(args,{inputFd,logFd}){
 built=true;calls.push(['build',...args]);assert.ok(args.includes('--force-rm'));assert.equal(args.at(-1),'-');
 const input=fs.readFileSync(inputFd);inputHash=createHash('sha256').update(input).digest('hex');
 images.set(id('d'),{Id:id('d'),Parent:id('a'),RepoTags:[],RepoDigests:[],RootFS:{Type:'layers',Layers:[layer('1'),layer('4')]}});
 if(scenario==='unproven-extra')images.set(id('8'),{Id:id('8'),Parent:id('a'),RepoTags:[],RepoDigests:[],RootFS:{Type:'layers',Layers:[layer('1'),layer('8')]}});
 if(scenario==='ambiguous-prefix')images.set('sha256:'+ 'd'.repeat(12)+'7'.repeat(52),{Id:'sha256:'+'d'.repeat(12)+'7'.repeat(52),Parent:id('a'),RepoTags:[],RepoDigests:[],RootFS:{Type:'layers',Layers:[layer('1'),layer('7')]}});
 const cache=scenario==='ambiguous-prefix'?'d'.repeat(12):'d'.repeat(64);
 if(scenario==='build-failure'){
  fs.writeSync(logFd,`Step 1/3 : FROM node:test\n ---> ${'a'.repeat(64)}\nStep 2/3 : RUN setup\n ---> ${cache}\nStep 3/3 : RUN fails\nThe command returned a non-zero code: 7\n`);
  return {status:7,signal:null};
 }
 images.set(id('e'),{Id:id('e'),Parent:id('a'),RepoTags:[`${options.kind==='app'?'learnharness-personal':'learnharness-gateway'}:candidate`],RepoDigests:[],RootFS:{Type:'layers',Layers:[layer('1'),layer('5')]}});
 fs.writeSync(logFd,`Step 1/4 : FROM node:test\n ---> ${'a'.repeat(64)}\nStep 2/4 : RUN setup\n ---> ${cache}\nStep 3/4 : FROM node:test\n ---> ${'a'.repeat(64)}\nStep 4/4 : COPY context /app\n ---> ${'e'.repeat(64)}\nSuccessfully built ${'e'.repeat(12)}\n`);
 fs.writeFileSync(args[args.indexOf('--iidfile')+1],id('e')+'\n',{mode:0o600});
 return {status:0,signal:null};
}
const dependency={root,run,build,toolDirectory:path.join(root,'tooling'),emit:value=>{if(value.receiptFile)receiptPath=value.receiptFile;}};
if(scenario==='cancel-exit0'||scenario==='cancel-exit7')dependency.build=(args,options)=>{built=true;return spawnBuild(args,options);};
if(scenario==='progress-failure')dependency.persistProgress=()=>{throw Error('synthetic disk write failure');};
const result=await runBuild(options,dependency);
assert.ok(fs.existsSync(result.receipt.receiptFile));
const lock=lockArguments(options);assert.equal(lock[0],'--exclusive');assert.equal(lock[1],'--nonblock');assert.equal(lock.filter(value=>value==='/var/www/learnharness/.release-update.lock').length,1);
const receiptDirectory=path.dirname(result.receipt.receiptFile);
console.log(JSON.stringify({exitCode:result.exitCode,receipt:result.receipt,calls,built,remaining:[...images.keys()],inputHash,progressPersisted,receiptDirectory,lockArguments:lock}));
