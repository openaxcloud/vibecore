"""Exercise actual deploy-main Bash steps. Only the synthetic transport is executable."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / '.github/workflows/deploy-main.yml'
STEPS = yaml.safe_load(WORKFLOW.read_text())['jobs']['build-and-deploy']['steps']
BUILDS = [s['run'] for s in STEPS if 'gcloud builds submit \\' in s.get('run', '')]
SHA = 'a' * 40
ID = '11111111-1111-4111-8111-111111111111'
FAKE = r'''
import json, os, sys
from pathlib import Path
import yaml

args = sys.argv[1:]
case = os.environ['CASE']
bid = '11111111-1111-4111-8111-111111111111'
digest = 'sha256:' + '1'*64
def arg(name):
    return next(x.split('=',1)[1] for x in args if x.startswith('--'+name+'='))
with open('calls','a') as log:
    print(' '.join(args[:2]), file=log)
if args[:2] == ['artifacts','docker']:
    print('sha256:'+'2'*64 if case=='drift' and '/web:' in args[4] else digest)
elif args[:2] == ['builds','submit']:
    config=yaml.safe_load(Path(arg('config')).read_text())
    subs=config['substitutions']
    subs.update(_PROJECT='fixture',_REGION='test',_REPO='testrepo')
    subs.update(x.split('=',1) for x in arg('substitutions').split(','))
    def expand(v):
        for k,val in subs.items():
            v=v.replace('${'+k+'}',str(val))
        return v
    tags=config.get('tags',[])
    steps=[dict(id=s['id'],name=s['name'],status='SUCCESS',args=['PRIVATE_CODE_CANARY'])
           for s in config['steps']]
    subs['_PRIVATE_EXTRA']='SECRET_CANARY'
    imgs=[dict(name=expand(v),digest=digest) for v in config['images']]
    row=dict(id=bid,name='projects/fixture/locations/test/builds/'+bid,projectId='fixture',
             status='SUCCESS',tags=tags,steps=steps,substitutions=subs,results=dict(images=imgs))
    row.update(createTime='2026-01-01T00:00:00Z', startTime='2026-01-01T00:01:00Z',
               finishTime='2026-01-01T00:15:00Z', source={'storageSource':{
                 'bucket':'fixture','object':'PRIVATE_CODE_CANARY','generation':'123'}},
               logUrl='https://example.invalid/SECRET_CANARY',images=[img['name'] for img in imgs])
    Path('response').write_text(json.dumps(row))
    if case=='malformed': print('wrong id')
    elif case not in ('lost','duplicate','missing','late','transport','page','list_object'): print(bid)
    sys.exit(1 if case in ('lost','duplicate','missing','late','transport','INTERNAL_ERROR','FAILURE','postsign') else 0)
elif args[:2] in (['builds','list'], ['builds','describe']):
    assert arg('project')=='fixture' and arg('region')=='test' and arg('format')=='json'
    row=json.loads(Path('response').read_text())
    listing=args[1]=='list'
    if listing:
        assert arg('limit')=='2'
        assert any(t in arg('filter') for t in row['tags'] if t.startswith('attempt-'))
    else:
        assert args[2]==bid
    n=Path('calls').read_text().count('builds '+args[1])
    if case=='transport': sys.exit(1)
    if case=='missing' or (case=='late' and n<3): print('[]'); sys.exit()
    if case in ('INTERNAL_ERROR','FAILURE','WORKING','TIMEOUT','CANCELLED'): row['status']=case
    if case=='postsign': row['status']='INTERNAL_ERROR'
    if case=='wrong_id' or (case=='switch' and n>1):
        row['id']='22222222-2222-4222-8222-222222222222'
        row['name']=row['name'][:-36]+row['id']
    if case=='switch' and n==1: row['status']='WORKING'
    if case=='postpush': row['status']='FAILURE'
    if case=='badjson': print('{'); sys.exit()
    if case=='wrong_image': row['results']['images'][0]['name']+='-other'
    if case=='prior': row['tags']=['attempt-old' if t.startswith('attempt-') else t for t in row['tags']]
    if case=='project': row['projectId']='other'
    if case=='region': row['name']=row['name'].replace('/test/','/other/')
    if case in ('sha','tier','attempt','config','run','repository'):
        row['tags']=[t[:-1]+'x' if t.startswith(case+'-') else t for t in row['tags']]
    if case=='short': row['substitutions']['_SHORT_SHA']='bbbbbbbbbb'
    if case=='inputs': row['substitutions']['_DEPS_TAG']='other'
    if case=='sign': next(s for s in row['steps'] if s['id']=='sign-image')['status']='FAILURE'
    if case=='partial': row['results']['images'].pop()
    if case=='duplicate_image': row['results']['images'].append(row['results']['images'][0])
    if case=='latest': row['results']['images'][-1]['digest']='sha256:'+'3'*64
    if case=='invalid': row['results']['images'][0]['digest']='bad'
    if case.startswith('missing_'):
        row.pop(case.removeprefix('missing_'))
    if case=='dup_field':
        print('{"id":"other",'+json.dumps(row)[1:]); sys.exit()
    if case=='dup_sign': row['steps'].append(next(x for x in row['steps'] if x['id']=='sign-image'))
    if case=='missingpush': row['steps']=[x for x in row['steps'] if x['id']!='push-image']
    if case=='nosign': row['steps']=[x for x in row['steps'] if x['id']!='sign-image']
    if case=='null_digest': row['results']['images'][0]['digest']=None
    if case=='dup_tag': row['tags'].append(row['tags'][0])
    if case=='status_leak': row['status']='SECRET_CANARY'
    if case=='page': print(json.dumps(dict(builds=[row],nextPageToken='PRIVATE_CODE_CANARY')))
    elif case=='list_object': print(json.dumps(row))
    elif case=='describe_array': print(json.dumps([row]))
    elif case=='duplicate': print(json.dumps([row,row]))
    else: print(json.dumps([row] if listing else row))
else: raise SystemExit(95)
'''

class Receipts(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.d=Path(self.tmp.name)
        (self.d/'infra').symlink_to(ROOT/'infra')
        (self.d/'scripts').symlink_to(ROOT/'scripts')
        (self.d/'bin').mkdir()
        for cmd in 'python3 bash jq grep mv sed'.split():
            (self.d/'bin'/cmd).symlink_to(shutil.which(cmd))
        stub=self.d/'bin/gcloud'
        stub.write_text('#!'+shutil.which('python3')+'\n'+FAKE)
        stub.chmod(0o700)
        self.env=dict(PATH=str(self.d/'bin'),RUNNER_TEMP=str(self.d),GITHUB_ENV=str(self.d/'env'),
                      TARGET_SHA=SHA,SHORT_SHA=SHA[:10],BUILD_SOURCE_DIR=str(self.d),
                      GITHUB_REPOSITORY='openaxcloud/vibecore',GITHUB_RUN_ID='123',GITHUB_RUN_ATTEMPT='1',
                      GCP_PROJECT_ID='fixture',GAR_LOCATION='test',GAR_REPO='testrepo')
        script=ROOT/'scripts/ci/cloud-build-receipt.py'
        if script.exists():
            shutil.copy(script,self.d/script.name)

    def shell(self,script,case='ok'):
        for tier in ['runtime','admin','web','wsagent']:
            script=script.replace('${{ steps.tiers.outputs.'+tier+' }}','true')
        script=script.replace('/tmp/services.',str(self.d)+'/services.')
        result=subprocess.run(['/bin/bash','-e','-c',script],cwd=self.d,env=dict(self.env,CASE=case),
                              timeout=35,capture_output=True,text=True)
        if (self.d/'env').exists():
            self.env.update(x.split('=',1) for x in (self.d/'env').read_text().splitlines())
        return result

    def calls(self,what):
        return (self.d/'calls').read_text().count('builds '+what)

    def test_artifact_after_failure(self):
        upload=next(s for s in STEPS if s.get('name','').startswith('Preserve Cloud Build receipts'))
        self.assertTrue(upload['uses'].startswith('actions/upload-artifact@'))
        self.assertTrue(upload['if'].startswith('always() &&'))
        self.assertEqual(upload['with']['if-no-files-found'],'error')
        self.assertLess(STEPS.index(upload),next(i for i,s in enumerate(STEPS)
                                                if s.get('name','').startswith('Install Trivy')))
        for tier in ['runtime','web','wsagent','admin']:
            self.assertIn(f"steps.submit_{tier}.outcome == 'failure'",upload['if'])
        # A successful tier followed by an ordinary failure. Collect only the
        # paths from the real action configuration without contacting GitHub.
        self.assertEqual(self.shell(BUILDS[0]).returncode,0)
        self.assertNotEqual(self.shell(BUILDS[1],'INTERNAL_ERROR').returncode,0)
        root=self.d/'build-receipts'
        (root/'web/raw.json').write_text('SECRET_CANARY')
        (root/'web/code.yaml').write_text('PRIVATE_CODE_CANARY')
        paths=[Path(line.replace('${{ runner.temp }}',str(self.d)))
               for line in upload['with']['path'].splitlines()]
        self.assertEqual(set(paths),{root/tier/file for tier in ('runtime','web','wsagent','admin')
                                     for file in ('receipt.json','events.jsonl')})
        selected={str(path.relative_to(root)):path.read_text() for path in paths if path.is_file()}
        self.assertEqual(set(selected),{'runtime/receipt.json','runtime/events.jsonl','web/events.jsonl'})
        self.assertIn('INTERNAL_ERROR',selected['web/events.jsonl'])
        self.assertNotIn('CANARY',json.dumps(selected))
        self.assertEqual(self.calls('list'),0)
        self.assertEqual(self.calls('describe'),2)

    def test_lost(self):
        result=self.shell(BUILDS[1],'lost')
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.env['WEB_BUILD_ID'],ID)
        self.assertEqual(self.calls('submit'),1)
        self.assertEqual(self.calls('list'),1)
        receipt=json.loads((self.d/'build-receipts/web/receipt.json').read_text())
        self.assertEqual(receipt['sha'],SHA)
        self.assertEqual(receipt['id'],ID)
        self.assertEqual(receipt['tier'],'web')
        self.assertNotIn('inputs',receipt)
        self.assertEqual(len(receipt['digests']),2)

    def test_config_must_match_staged_tree(self):
        staged=self.d/'staged'
        (staged/'infra/cloudbuild').mkdir(parents=True)
        (staged/'infra/cloudbuild/single-web.yaml').write_text('steps: []')
        self.env['BUILD_SOURCE_DIR']=str(staged)
        result=self.shell(BUILDS[1])
        self.assertNotEqual(result.returncode,0)
        self.assertIn('config differs from gated archive',result.stderr)
        self.assertFalse((self.d/'calls').exists())

    def test_late(self):
        result=self.shell(BUILDS[1],'late')
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.calls('list'),3)
        self.assertEqual(self.calls('submit'),1)
        self.assertEqual(self.env['WEB_BUILD_ID'],ID)

    def test_exclusive_intent(self):
        self.assertEqual(self.shell(BUILDS[1],'FAILURE').returncode,1)
        self.assertNotEqual(self.shell(BUILDS[1]).returncode,0)
        self.assertEqual(self.calls('submit'),1)
        self.assertNotIn('WEB_BUILD_ID',self.env)

    def test_drift(self):
        self.assertEqual(len(BUILDS),4)
        for script in BUILDS:
            result=self.shell(script)
            self.assertEqual(result.returncode,0,result.stderr)
        resolve=next(s['run'] for s in STEPS if s.get('name','').startswith('Resolve immutable image'))
        ok=self.shell(resolve)
        self.assertEqual(ok.returncode,0,ok.stderr)
        self.assertEqual(len(json.loads((self.d/'services.json').read_text())),9)
        drift=self.shell(resolve,'drift')
        self.assertNotEqual(drift.returncode,0)
        self.assertIn('registry and build output disagree',drift.stderr)
        self.env['WEB_BUILD_ID']='22222222-2222-4222-8222-222222222222'
        self.assertNotEqual(self.shell(resolve).returncode,0)
        self.env['WEB_BUILD_ID']=ID
        self.env['TARGET_SHA']=SHA[:10]+'b'*30
        self.assertNotEqual(self.shell(resolve).returncode,0)
        self.env['TARGET_SHA']=SHA
        self.env['GITHUB_RUN_ATTEMPT']='2'
        self.assertNotEqual(self.shell(resolve).returncode,0)
        self.assertEqual(self.calls('submit'),4)

def refusal(case):
    def test(self):
        r=self.shell(BUILDS[1],case)
        self.assertNotEqual(r.returncode,0)
        self.assertNotIn('WEB_BUILD_ID',self.env)
        self.assertEqual(self.calls('submit'),1)
        expected=3 if case in ('missing','transport','WORKING') else 2 if case=='switch' else 0 if case=='malformed' else 1
        self.assertEqual(self.calls('list')+self.calls('describe'),expected)
        self.assertNotIn('SECRET_CANARY',(self.d/'build-receipts/web/events.jsonl').read_text())
        audit=self.d/'build-receipts/web'
        self.assertFalse((audit/'receipt.json').exists())
        self.assertIn('"event": "intent"',(audit/'events.jsonl').read_text())
    return test

for name in ('missing transport WORKING switch duplicate malformed INTERNAL_ERROR FAILURE TIMEOUT CANCELLED '
             'postsign postpush wrong_id project region sha tier attempt config run repository short inputs sign '
             'partial duplicate_image latest invalid wrong_image prior badjson page list_object describe_array '
             'dup_field dup_sign missingpush nosign null_digest dup_tag status_leak missing_name missing_id '
             'missing_projectId missing_results missing_tags missing_status missing_steps missing_substitutions').split():
    setattr(Receipts,'test_refuse_'+name,refusal(name))

if __name__=='__main__':
    unittest.main()
