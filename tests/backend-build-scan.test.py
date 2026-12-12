"""HARNESS_ONLY controls; no scanner, container, network or admission execution."""
import importlib.util
import io
import json
import tarfile
import tempfile
import subprocess
import unittest
from unittest.mock import patch, MagicMock
from pathlib import Path
spec=importlib.util.spec_from_file_location('qualification','scripts/portable/backend-build-scan.py')
q=importlib.util.module_from_spec(spec);spec.loader.exec_module(q)
class QualificationTests(unittest.TestCase):
    def test_current_policy_block_still_stops_at_inputs(self):
        summary={'result':'BACKEND_BUILD_SCAN_QUALIFICATION_PARTIAL','product':'NOT_BUILT','admitted':False,'runtime':'NOT_EXECUTED'}
        q.finish_input_inspection(summary,[('grype','CVE-2026-5435','libc6','2','HIGH')])
        self.assertEqual(summary['result'],'BACKEND_BUILD_SCAN_FINDINGS_CONFIRMED_BLOCKED')
        self.assertEqual(summary['base'],'BLOCKING_FINDINGS_CONFIRMED')
        self.assertEqual(summary['product'],'NOT_BUILT')
        self.assertFalse(summary['admitted'])
        self.assertEqual(summary['runtime'],'NOT_EXECUTED')
    def test_os_success_does_not_invent_bundled_node_qualification(self):
        summary={'result':'BACKEND_BUILD_SCAN_QUALIFICATION_PARTIAL','product':'NOT_BUILT','admitted':False,'runtime':'NOT_EXECUTED'}
        q.finish_input_inspection(summary,[])
        self.assertEqual(summary['result'],'BACKEND_BUILD_SCAN_QUALIFICATION_PARTIAL')
        self.assertEqual(summary['base'],'SCANNER_CHECKS_PASS_VENDOR_APPLICABILITY_INCOMPLETE')
        self.assertEqual(summary['boundary'],'NODE_BUNDLED_ZLIB_CURRENT_SOURCE_BACKPORT_EVIDENCE_REQUIRED')
        self.assertEqual(summary['productCaller'],'NOT_IMPLEMENTED_PENDING_INPUT_QUALIFICATION')
        self.assertEqual(summary['product'],'NOT_BUILT')
        self.assertFalse(summary['admitted'])
        self.assertEqual(summary['runtime'],'NOT_EXECUTED')
    def test_substituted_descriptor(self):
        with self.assertRaisesRegex(ValueError,'DESCRIPTOR_SUBSTITUTED'):q.descriptor(b'{}',{'digest':'sha256:'+'0'*64,'size':2})
    def test_wrong_architecture(self):
        with self.assertRaisesRegex(ValueError,'ARCHITECTURE_AMBIGUOUS'):q.select_platform({'manifests':[{'platform':{'os':'linux','architecture':'amd64'}}]},'arm64')
    def test_ambiguous_platform(self):
        d={'platform':{'os':'linux','architecture':'amd64'}}
        with self.assertRaises(ValueError):q.select_platform({'manifests':[d,d]},'amd64')
    def test_path_traversal(self):
        for name in ('../x','a/../../x','/tmp/x','a\\b'):
            with self.subTest(name=name),self.assertRaises(ValueError):q.member_safe(tarfile.TarInfo(name))
    def test_unsafe_links(self):
        m=tarfile.TarInfo('x');m.type=tarfile.SYMTYPE;m.linkname='../escape'
        with self.assertRaisesRegex(ValueError,'ARCHIVE_LINK_UNSAFE'):q.member_safe(m)
        m.linkname='safe'
        with self.assertRaisesRegex(ValueError,'ARCHIVE_TYPE_UNSAFE'):q.member_safe(m,True)
    def test_safe_image_link_never_extracted(self):
        m=tarfile.TarInfo('usr/lib/x');m.type=tarfile.SYMTYPE;m.linkname='/lib/safe';self.assertEqual(q.member_safe(m),'usr/lib/x')
    def test_tool_archive_refuses_link(self):
        raw=io.BytesIO()
        with tarfile.open(fileobj=raw,mode='w:gz') as a:
            m=tarfile.TarInfo('tool');m.type=tarfile.SYMTYPE;m.linkname='other';a.addfile(m)
        with tempfile.TemporaryDirectory() as t,self.assertRaises(ValueError):q.unpack_tools(raw.getvalue(),Path(t))
    def test_malformed_truncated_report(self):
        with tempfile.TemporaryDirectory() as t:
            p=Path(t)/'report';p.write_text('{')
            with self.assertRaises(json.JSONDecodeError):q.read_json(p)
    def test_private_finding_rejected(self):
        for row in [('grype','CVE-2026-5435','password=secret with space','1','HIGH'),('grype','private/token','libc6','1','HIGH')]:
            with self.subTest(row=row),self.assertRaises(ValueError):q.project_findings([row])
    def test_finding_bound(self):
        with self.assertRaisesRegex(ValueError,'PUBLIC_FINDING_BOUND'):q.project_findings([('grype','CVE-2026-5435','libc6','1','HIGH')]*101)
    def test_cleanup_foreign_marker(self):
        with tempfile.TemporaryDirectory() as t:
            parent=Path(t).resolve();root=parent/'owned';root.mkdir();q.write(root/'owner.json',{'source':'foreign'})
            with self.assertRaisesRegex(ValueError,'CLEANUP_OWNER_MISMATCH'):q.validate_owner(root,parent,{'source':'expected'})
            self.assertTrue(root.exists())
    def test_cleanup_escape(self):
        with tempfile.TemporaryDirectory() as t,self.assertRaisesRegex(ValueError,'CLEANUP_PATH_UNSAFE'):q.validate_owner(Path(t).resolve(),Path(t).resolve(),{})
    def fixtures(self):
        now=q.stamp();digest='sha256:'+'1'*64
        t={'SchemaVersion':2,'Metadata':{'ImageID':digest},'Results':[{'Class':'os-pkgs','Target':'vendor-base','Type':'debian','Vulnerabilities':[]}]}
        g={'source':{'target':{'imageID':digest}},'matches':[],'descriptor':{'version':'0.110.0'}}
        s={'spdxVersion':'SPDX-2.3','packages':[{'name':'node'}]}
        m={k:{'version':v,'databaseUpdatedAt':now,'databaseSha256':'2'*64,'ignoreUnfixed':False,'severityThreshold':'HIGH'} for k,v in [('trivy','0.70.0'),('grype','0.110.0')]}
        return t,g,s,digest,{'trivy':0,'grype':0},m
    def test_withheld_counts_preserve_order_and_refusal(self):
        trivy,grype,sbom,subject,exits,metadata=self.fixtures()
        trivy['Results'][0]['Vulnerabilities']=[
            dict(PkgName='published',InstalledVersion='1',Severity='HIGH'),
            dict(PkgName='published',InstalledVersion='2',Severity='CRITICAL')]
        trivy['Results'].append(dict(Class='lang-pkgs',Target='private-target',Vulnerabilities=[
            dict(PkgName='private-package',InstalledVersion='1',Severity='LOW'),
            dict(PkgName='private-package',InstalledVersion='1',Severity='UNKNOWN')]))
        grype['matches']=[dict(vulnerability={'severity':'High'}, artifact={'type':'npm','name':'private-js','version':'2'})]
        grype['ignoredMatches']=[dict(vulnerability={'severity':'Unknown'},artifact={'type':'private-other','name':'private-p','version':'3'})]
        args=trivy,grype,sbom,subject,dict(trivy=1,grype=2),metadata
        original=q.scanner_policy(*args)
        categories=[]
        rows=q.scanner_policy(*args,categories=categories)
        self.assertEqual(rows,original)
        self.assertEqual(len(rows),5)
        result=q.withheld_counts(rows,categories,{'published':'1'})
        self.assertEqual(result,{'trivy':{'os':1,'language':1,'other':0},'grype':{'os':0,'language':1,'other':1}})
        self.assertNotIn('private',json.dumps(result))
        summary={};q.finish_input_inspection(summary,rows)
        self.assertEqual(summary['result'],'BACKEND_BUILD_SCAN_FINDINGS_CONFIRMED_BLOCKED')

    def test_withheld_counts_do_not_merge_duplicate_matches(self):
        row=('grype','hidden','private','3','HIGH')
        result=q.withheld_counts([row,row],['os','os'],{})
        self.assertEqual(result['grype']['os'],2)

    def test_withheld_counts_reject_unknown_fields_and_length_mismatch(self):
        row=('trivy','hidden','private','3','UNKNOWN')
        for classes in [[],['os','os'],['private']]:
            with self.assertRaises(ValueError):
                q.withheld_counts([row],classes,{})

    def test_withheld_counts_clean_report_has_no_findings(self):
        categories=[]
        self.assertEqual(q.scanner_policy(*self.fixtures(),categories=categories),[])
        self.assertEqual(sum(sum(x.values()) for x in q.withheld_counts([],categories,{}).values()),0)

    def test_subject_substitution(self):
        t,g,s,d,e,m=self.fixtures();t['Metadata']['ImageID']='sha256:'+'3'*64
        with self.assertRaisesRegex(ValueError,'TRIVY_SUBJECT'):q.scanner_policy(t,g,s,d,e,m)
    def test_scanner_failure(self):
        t,g,s,d,e,m=self.fixtures();e['grype']=1
        with self.assertRaisesRegex(ValueError,'SCANNER_PROCESS_FAILED'):q.scanner_policy(t,g,s,d,e,m)
    def test_ignored_unknown_prohibited(self):
        t,g,s,d,e,m=self.fixtures();g['ignoredMatches']=[{'vulnerability':{'id':'CVE-2026-5435','severity':'Unknown'},'artifact':{'name':'libc6','version':'2'}}]
        self.assertEqual(len(q.scanner_policy(t,g,s,d,e,m)),1)
    def test_nonzero_without_findings(self):
        t,g,s,d,e,m=self.fixtures();e['trivy']=1
        with self.assertRaisesRegex(ValueError,'SCANNER_FAILURE_WITHOUT'):q.scanner_policy(t,g,s,d,e,m)
    def test_grype_threshold_exit_two_with_own_findings(self):
        t,g,s,d,e,m=self.fixtures();e['grype']=2
        g['matches']=[{'vulnerability':{'id':'CVE-2026-5435','severity':'High'},'artifact':{'name':'libc6','version':'2'}}]
        self.assertEqual(len(q.scanner_policy(t,g,s,d,e,m)),1)
        e['grype']=1
        with self.assertRaisesRegex(ValueError,'SCANNER_PROCESS_FAILED'):q.scanner_policy(t,g,s,d,e,m)
    def test_grype_threshold_without_own_findings(self):
        t,g,s,d,e,m=self.fixtures();e['grype']=2
        t['Results'][0]['Vulnerabilities']=[{'VulnerabilityID':'CVE-2026-5435','PkgName':'libc6','InstalledVersion':'2','Severity':'HIGH'}]
        with self.assertRaisesRegex(ValueError,'SCANNER_FAILURE_WITHOUT'):q.scanner_policy(t,g,s,d,e,m)
    def test_trivy_uses_oci_directory(self):
        with tempfile.TemporaryDirectory() as t:
            root=Path(t);layout=root/'oci';layout.mkdir()
            commands=q.scanner_commands(root,layout,{'trivy':'mock-trivy','grype':'mock-grype'})
            self.assertEqual(commands['trivy'][commands['trivy'].index('--input')+1],str(layout))
            self.assertIn('oci-dir:'+str(layout),commands['grype'])
    def test_missing_first_report_preserves_other_raw_hashes(self):
        with tempfile.TemporaryDirectory() as t:
            root=Path(t);summary={}
            for name in ('grype.json','sbom.json','scanner-metadata.json'):q.write(root/name,{'private':'PRIVATE_MARKER'})
            with self.assertRaisesRegex(ValueError,'REPORT_COLLECTION_INCOMPLETE'):q.capture_reports(root,'sha256:'+'1'*64,summary)
            self.assertEqual(summary['reports']['trivy.json']['status'],'MISSING')
            self.assertEqual(summary['reports']['grype.json']['status'],'JSON_PARSED')
            self.assertEqual(summary['reportHashes']['grype.json'],q.sha((root/'grype.json').read_bytes()))
            self.assertNotIn('PRIVATE_MARKER',json.dumps(summary))
            self.assertEqual(len(list(root.glob('*.bytes-receipt.json'))),4)
    def test_invalid_report_preserves_all_original_byte_receipts(self):
        with tempfile.TemporaryDirectory() as t:
            root=Path(t);summary={}
            for name in ('trivy.json','grype.json','sbom.json','scanner-metadata.json'):q.write(root/name,b'{' if name=='trivy.json' else b'{}')
            with self.assertRaisesRegex(ValueError,'REPORT_PARSE_INVALID'):q.capture_reports(root,'sha256:'+'1'*64,summary)
            self.assertEqual(summary['reports']['trivy.json']['status'],'JSON_INVALID')
            self.assertEqual(len(summary['reportHashes']),4)
            self.assertEqual(summary['reports']['grype.json']['status'],'JSON_PARSED')
    def test_missing_scope(self):
        t,g,s,d,e,m=self.fixtures();t['Results']=[{'Class':'lang-pkgs','Target':'package.json'}]
        with self.assertRaisesRegex(ValueError,'OS_COVERAGE_MISSING'):q.scanner_policy(t,g,s,d,e,m)
    def test_stale_database(self):
        t,g,s,d,e,m=self.fixtures();m['grype']['databaseUpdatedAt']='2000-01-01T00:00:00Z'
        with self.assertRaisesRegex(ValueError,'DATABASE_STALE'):q.scanner_policy(t,g,s,d,e,m)
    def test_no_launch_or_admission_and_source_guard(self):
        source=Path('scripts/portable/backend-build-scan.py').read_text()
        self.assertNotIn('admit-artifact',source);self.assertNotIn('docker run',source);self.assertNotIn('compose',source)
        self.assertIn('COMMITTED_CLEAN_SOURCE_REQUIRED',source);self.assertIn('FROZEN_INPUTS_CHANGED',source)
        workflow=Path('.github/workflows/portable-staging-foundation.yml').read_text()
        self.assertIn('fail-fast: false',workflow);self.assertIn("github.event.pull_request.number == 28",workflow)
        self.assertIn('raise SystemExit(main())',source)
        self.assertIn('python3 scripts/portable/backend-build-scan.py --retain-prior-block\n',workflow)
        self.assertNotIn('python3 scripts/portable/backend-build-scan.py --base-only\n',workflow)
        self.assertNotIn('python3 scripts/portable/backend-build-scan.py\n',workflow)
    def test_one_scanner_finding_cannot_excuse_other_failure(self):
        t,g,s,d,e,m=self.fixtures();e['trivy']=1
        g['matches']=[{'vulnerability':{'id':'CVE-2026-5435','severity':'High'},'artifact':{'name':'libc6','version':'2'}}]
        with self.assertRaisesRegex(ValueError,'SCANNER_FAILURE_WITHOUT'):q.scanner_policy(t,g,s,d,e,m)
    def test_cleanup_refuses_descendant_hardlink(self):
        import os
        with tempfile.TemporaryDirectory() as t:
            parent=Path(t).resolve();root=parent/'owned';root.mkdir();identity={'source':'expected'};q.write(root/'owner.json',identity)
            (root/'one').write_text('x');os.link(root/'one',root/'two')
            with patch.object(q.os,'getuid',return_value=root.stat().st_uid,create=True),self.assertRaisesRegex(ValueError,'CLEANUP_DESCENDANT_UNSAFE'):q.validate_owner(root,parent,identity)
            self.assertTrue(root.exists())
    def test_process_timeout_is_private_and_settled(self):
        class Child:
            pid=999999
            returncode=0
            def poll(self):return None
            def wait(self,timeout=None):return 0
        with tempfile.TemporaryDirectory() as t:
            root=Path(t);summary={'processes':[]};unsettled=set();fn=q.private_process(root,summary,unsettled)
            original=Path.iterdir
            def iterate(p):return iter([]) if p.name=='proc' else original(p)
            with patch.object(q.subprocess,'Popen',return_value=Child()),patch.object(q.os,'killpg',side_effect=ProcessLookupError,create=True),patch.object(Path,'iterdir',iterate),patch.object(q.time,'sleep'):
                with self.assertRaisesRegex(ValueError,'PROCESS_BOUND_OR_TIMEOUT'):fn('timeout',['mock-tool'],timeout=0)
            self.assertFalse(unsettled);self.assertEqual(summary['processes'][0]['exit'],0)
            self.assertTrue((root/'1.receipt.json').exists())
    def test_process_overflow_and_raw_stderr_redaction(self):
        class Child:
            pid=999999
            returncode=2
            def poll(self):return None
            def wait(self,timeout=None):return 2
        with tempfile.TemporaryDirectory() as t:
            root=Path(t);summary={'processes':[]};unsettled=set();fn=q.private_process(root,summary,unsettled)
            def spawn(*args,**kwargs):kwargs['stderr'].write(b'PRIVATE_MARKER_MUST_STAY_PRIVATE');kwargs['stderr'].flush();return Child()
            original=Path.iterdir
            def iterate(p):return iter([]) if p.name=='proc' else original(p)
            with patch.object(q.subprocess,'Popen',side_effect=spawn),patch.object(q.os,'killpg',side_effect=ProcessLookupError,create=True),patch.object(Path,'iterdir',iterate),patch.object(q.time,'sleep'),patch.object(q,'PRIVATE_LIMIT',8):
                with self.assertRaisesRegex(ValueError,'PROCESS_BOUND_OR_TIMEOUT'):fn('overflow',['mock-tool'])
            self.assertNotIn('PRIVATE_MARKER',json.dumps(summary));self.assertNotIn('PRIVATE_MARKER',(root/'1.receipt.json').read_text());self.assertFalse(unsettled)
    def test_process_normal_nonzero_preserved_and_temp_owned(self):
        class Child:
            pid=999999
            returncode=2
            def poll(self):return 2
            def wait(self,timeout=None):return 2
        with tempfile.TemporaryDirectory() as t:
            root=Path(t);summary={'processes':[]};unsettled=set();fn=q.private_process(root,summary,unsettled);seen={}
            def spawn(*args,**kwargs):seen.update(kwargs['env']);kwargs['stderr'].write(b'PRIVATE_MARKER');return Child()
            original=Path.iterdir
            def iterate(p):return iter([]) if p.name=='proc' else original(p)
            with patch.object(q.subprocess,'Popen',side_effect=spawn),patch.object(q.os,'killpg',side_effect=ProcessLookupError,create=True),patch.object(Path,'iterdir',iterate):
                code,_=fn('failure',['mock-tool'])
            self.assertEqual(code,2);self.assertFalse(unsettled);self.assertNotIn('PRIVATE_MARKER',json.dumps(summary))
            for k in ('HOME','TMPDIR','XDG_CACHE_HOME','SYFT_CACHE_DIR'):self.assertTrue(Path(seen[k]).is_relative_to(root))
    def test_missing_source_preflight_executed(self):
        env={'GITHUB_ACTIONS':'true','RUNNER_ENVIRONMENT':'github-hosted','RUNNER_OS':'Linux','GITHUB_REPOSITORY':'vsairohith67/nalanda-school-erp','PORTABLE_CI_EXCEPTION':'OWNER_AUTHORIZED','EXPECTED_SHA':'','TARGET_ARCHITECTURE':'amd64'}
        with patch.dict(q.os.environ,env,clear=True),patch.object(q.platform,'system',return_value='Linux'),patch.object(q.os,'getuid',return_value=1000,create=True),self.assertRaisesRegex(ValueError,'SOURCE_OR_NATIVE_ARCHITECTURE_INVALID'):q.run()
    def test_substituted_source_preflight_executed(self):
        env={'GITHUB_ACTIONS':'true','RUNNER_ENVIRONMENT':'github-hosted','RUNNER_OS':'Linux','GITHUB_REPOSITORY':'vsairohith67/nalanda-school-erp','PORTABLE_CI_EXCEPTION':'OWNER_AUTHORIZED','EXPECTED_SHA':'a'*40,'TARGET_ARCHITECTURE':'amd64','GITHUB_RUN_ID':'1','GITHUB_RUN_ATTEMPT':'1','GITHUB_JOB':'backend-build-scan'}
        with patch.dict(q.os.environ,env,clear=True),patch.object(q.platform,'system',return_value='Linux'),patch.object(q.platform,'machine',return_value='x86_64'),patch.object(q.os,'getuid',return_value=1000,create=True),patch.object(q.subprocess,'check_output',return_value=b'b'*40),self.assertRaisesRegex(ValueError,'COMMITTED_CLEAN_SOURCE_REQUIRED'):q.run()
    def test_structurally_truncated_valid_json_refused(self):
        for result in ({'Class':'os-pkgs'},None):
            t,g,s,d,e,m=self.fixtures();t['Results']=[result]
            with self.subTest(result=result),self.assertRaisesRegex(ValueError,'TRIVY_RESULT_INVALID'):q.scanner_policy(t,g,s,d,e,m)
    def test_unregistered_normal_caller_publishes_without_node_or_build(self):
        import os
        env={'GITHUB_ACTIONS':'true','RUNNER_ENVIRONMENT':'github-hosted','RUNNER_OS':'Linux','GITHUB_REPOSITORY':'vsairohith67/nalanda-school-erp','PORTABLE_CI_EXCEPTION':'OWNER_AUTHORIZED','EXPECTED_SHA':'a'*40,'TARGET_ARCHITECTURE':'amd64','GITHUB_RUN_ID':'1','GITHUB_RUN_ATTEMPT':'1','GITHUB_JOB':'backend-build-scan'}
        with tempfile.TemporaryDirectory() as t:
            previous=Path.cwd()
            try:
                os.chdir(t)
                with patch.dict(q.os.environ,env,clear=True),patch.object(q.platform,'system',return_value='Linux'),patch.object(q.platform,'machine',return_value='x86_64'),patch.object(q.os,'getuid',return_value=1000,create=True),patch.object(q.subprocess,'check_output',side_effect=[b'a'*40,b'']),patch.object(q.subprocess,'Popen') as child:
                    self.assertEqual(q.run(),1)
                    child.assert_not_called()
                result=json.loads(Path('backend-build-scan-result.json').read_bytes())
                self.assertEqual(result['result'],'PRODUCTION_INPUT_TRUST_UNREGISTERED')
                self.assertEqual(result['processes'],[])
                self.assertEqual(result['product'],'NOT_BUILT')
                manifest=json.loads(Path('backend-build-scan-public-manifest.json').read_bytes())
                self.assertEqual(manifest['files'][0]['sha256'],q.sha(Path('backend-build-scan-result.json').read_bytes()))
            finally:
                os.chdir(previous)
    def test_explicit_base_dispatch_never_calls_product(self):
        with patch.object(q,'inspect_runtime_base',return_value=1) as base,patch.object(q,'run') as product:
            self.assertEqual(q.main(['--base-only']),1)
            base.assert_called_once_with();product.assert_not_called()
    def test_default_dispatch_retains_guarded_product_caller(self):
        with patch.object(q,'inspect_runtime_base') as base,patch.object(q,'run',return_value=1) as product:
            self.assertEqual(q.main([]),1)
            product.assert_called_once_with();base.assert_not_called()
    def test_unknown_or_combined_arguments_refuse_before_dispatch(self):
        for args in (['--product'],['--base-only','--base-only'],['--base-only','extra']):
            with self.subTest(args=args),patch.object(q,'inspect_runtime_base') as base,patch.object(q,'run') as product:
                with self.assertRaisesRegex(ValueError,'BUILD_SCAN_ARGUMENTS_INVALID'):q.main(args)
                base.assert_not_called();product.assert_not_called()
    def candidate_fixture(self, root):
        config=json.loads(Path('config/runtime-base-candidates.json').read_bytes())
        event={'action':'synchronize','number':28,'pull_request':{'number':28,'updated_at':'2026-10-09T04:00:00Z','head':{'sha':'a'*40,'ref':'release/recovery-integration-1a','repo':{'full_name':'vsairohith67/nalanda-school-erp'}},'base':{'repo':{'full_name':'vsairohith67/nalanda-school-erp'}}}}
        file=root/'event.json';file.write_text(json.dumps(event))
        env={'BASE_CANDIDATE_ID':'official-node-alpine324','GITHUB_EVENT_NAME':'pull_request','GITHUB_RUN_ATTEMPT':'1','GITHUB_EVENT_PATH':str(file)}
        return config,event,env,file
    def test_candidate_is_explicit_base_only_and_preserves_production_pins(self):
        with tempfile.TemporaryDirectory() as t:
            config,event,env,file=self.candidate_fixture(Path(t))
            with patch.dict(q.os.environ,env,clear=True),patch.object(q.subprocess,'check_output',return_value=Path('config/runtime-base-candidates.json').read_bytes()):
                c=q.selected_base_candidate('a'*40,'amd64')
            self.assertTrue(c['candidateOnly']);self.assertFalse(c['productionCompatible'])
            self.assertEqual(c['packageFormat'],'apk');self.assertEqual(c['defaultUser'],'')
            self.assertIn('ARG RUNTIME_IMAGE='+q.RUNTIME,Path('Dockerfile').read_text())
            self.assertIn('ARG NODE_IMAGE='+q.BUILDER,Path('Dockerfile').read_text())
    def test_candidate_rejects_unknown_without_git_or_network(self):
        with patch.dict(q.os.environ,{'BASE_CANDIDATE_ID':'https://foreign/image:latest'},clear=True),patch.object(q.subprocess,'check_output') as git,patch.object(q,'request') as network:
            with self.assertRaisesRegex(ValueError,'BASE_CANDIDATE_UNKNOWN'):q.selected_base_candidate('a'*40,'amd64')
            git.assert_not_called();network.assert_not_called()
    def test_no_selector_retains_original_current_base_path(self):
        with patch.dict(q.os.environ,{},clear=True):self.assertIsNone(q.selected_base_candidate('a'*40,'amd64'))
        registry,headers=q.base_registry(None)
        self.assertEqual(registry,'https://gcr.io/v2/distroless/nodejs24-debian13/')
        self.assertNotIn('Authorization',headers)
    def test_candidate_event_scope_and_deadline_refusals(self):
        for change in ('fork','retry','other-head','other-branch','other-pr','expired','before-start','dispatch'):
            with self.subTest(change=change),tempfile.TemporaryDirectory() as t:
                config,event,env,file=self.candidate_fixture(Path(t))
                if change=='fork':event['pull_request']['head']['repo']['full_name']='foreign/repo'
                if change=='retry':env['GITHUB_RUN_ATTEMPT']='2'
                if change=='other-head':event['pull_request']['head']['sha']='b'*40
                if change=='other-branch':event['pull_request']['head']['ref']='main'
                if change=='other-pr':event['number']=29
                if change=='expired':event['pull_request']['updated_at']='2026-10-09T13:09:05Z'
                if change=='before-start':event['pull_request']['updated_at']='2026-10-09T03:09:04.999Z'
                if change=='dispatch':env['GITHUB_EVENT_NAME']='workflow_dispatch'
                file.write_text(json.dumps(event))
                with patch.dict(q.os.environ,env,clear=True),patch.object(q.subprocess,'check_output',return_value=Path('config/runtime-base-candidates.json').read_bytes()),self.assertRaises(ValueError):q.selected_base_candidate('a'*40,'amd64')
    def test_candidate_working_config_cannot_override_committed_config(self):
        with tempfile.TemporaryDirectory() as t:
            config,event,env,file=self.candidate_fixture(Path(t))
            with patch.dict(q.os.environ,env,clear=True),patch.object(q.subprocess,'check_output',return_value=b'{}'),self.assertRaisesRegex(ValueError,'BASE_CANDIDATE_CONFIG_CHANGED'):q.selected_base_candidate('a'*40,'amd64')
    def test_apk_records_are_actual_final_database_versions(self):
        self.assertEqual(q.apk_packages(b'P:musl\nV:1.2.5-r1\n\nP:libgcc\nV:15.2.0-r0\n\n'),{'musl':'1.2.5-r1','libgcc':'15.2.0-r0'})
        for raw in (b'',b'P:musl\n',b'P:musl\nV:1\n\nP:musl\nV:2\n'):
            with self.subTest(raw=raw),self.assertRaises(ValueError):q.apk_packages(raw)
    def test_virtual_final_filesystem_whiteout_preserves_no_stale_node(self):
        inventory={'usr/local/bin/node':{'type':'file','sha256':'old'},'usr/local/bin/other':{'type':'file'}}
        retained={'usr/local/bin/node':b'old'}
        m=tarfile.TarInfo('usr/local/bin/.wh.node');m.size=0
        q.record_candidate_member(None,m,inventory,retained)
        self.assertNotIn('usr/local/bin/node',inventory);self.assertNotIn('usr/local/bin/node',retained)
        self.assertIn('usr/local/bin/other',inventory)
    def test_virtual_opaque_directory_removes_lower_entries(self):
        inventory={'lib/apk/db/installed':{'type':'file'},'lib/apk/db/other':{'type':'file'},'usr/node':{'type':'file'}};retained={'lib/apk/db/installed':b'old'}
        q.record_candidate_member(None,tarfile.TarInfo('lib/apk/db/.wh..wh..opq'),inventory,retained)
        self.assertEqual(set(inventory),{'usr/node'});self.assertFalse(retained)
    def test_virtual_member_inspection_hashes_without_extraction(self):
        raw=io.BytesIO();data=b'P:musl\nV:1.2.5-r1\n\n'
        with tarfile.open(fileobj=raw,mode='w') as a:
            m=tarfile.TarInfo('lib/apk/db/installed');m.size=len(data);a.addfile(m,io.BytesIO(data))
        with tarfile.open(fileobj=io.BytesIO(raw.getvalue()),mode='r:') as a:
            inventory,retained={},{};q.record_candidate_member(a,a.getmembers()[0],inventory,retained)
        self.assertEqual(retained['lib/apk/db/installed'],data);self.assertEqual(inventory['lib/apk/db/installed']['sha256'],q.sha(data))
    def test_candidate_path_aliases_and_duplicate_layer_paths_refuse(self):
        for name in ('usr//node','usr/./node','usr/node/'):
            with self.subTest(name=name),self.assertRaisesRegex(ValueError,'CANDIDATE_PATH_NONCANONICAL'):q.canonical_candidate_name(tarfile.TarInfo(name))
        raw=io.BytesIO()
        with tarfile.open(fileobj=raw,mode='w') as a:
            a.addfile(tarfile.TarInfo('./usr/node'));a.addfile(tarfile.TarInfo('usr/node'))
        with tarfile.open(fileobj=io.BytesIO(raw.getvalue()),mode='r:') as a,self.assertRaisesRegex(ValueError,'CANDIDATE_LAYER_DUPLICATE_PATH'):q.candidate_layer_members(a,{}, {})
    def test_candidate_first_pass_bounds_apply_before_any_addition(self):
        for budget,size in (({'uncompressed':0,'deadline':0},1),({'uncompressed':4*1024**3,'deadline':q.time.monotonic()+900},1),({'uncompressed':0,'deadline':q.time.monotonic()+900},q.MAX_IMAGE+1)):
            inventory={'original':{'type':'file'}};retained={};m=tarfile.TarInfo('new');m.size=size
            with self.assertRaisesRegex(ValueError,'LAYER_INSPECTION_BOUND'):q.candidate_layer_members(iter([m]),inventory,retained,budget)
            self.assertEqual(set(inventory),{'original'})
    def test_candidate_hashing_refuses_expired_inspection_clock(self):
        with self.assertRaisesRegex(ValueError,'LAYER_INSPECTION_BOUND'):q.record_candidate_member(None,tarfile.TarInfo('new'),{}, {},0)
    def test_final_candidate_requires_current_regular_bytes_and_valid_ancestors(self):
        name='usr/local/bin/node';inventory={name:{'type':'file'},'usr/local':{'type':'link'}}
        with self.assertRaisesRegex(ValueError,'FINAL_CANDIDATE_ANCESTOR_INVALID'):q.final_candidate_regular(inventory,{name:b'new'},name)
        for inventory,retained in (({},{}),({name:{'type':'link'}},{name:b'old'}),({name:{'type':'file'}},{})):
            with self.assertRaisesRegex(ValueError,'FINAL_CANDIDATE_FILE_MISSING'):q.final_candidate_regular(inventory,retained,name)
    def test_retained_file_type_transition_cannot_reuse_old_bytes(self):
        for kind in (tarfile.SYMTYPE,tarfile.DIRTYPE,tarfile.LNKTYPE):
            with self.subTest(kind=kind):
                name='usr/local/bin/node';inventory={name:{'type':'file'}};retained={name:b'old'}
                m=tarfile.TarInfo(name);m.type=kind;m.linkname='/usr/local/bin/other'
                q.record_candidate_member(None,m,inventory,retained)
                self.assertNotIn(name,retained);self.assertNotEqual(inventory[name]['type'],'file')
    def test_directory_replaced_by_link_clears_descendants(self):
        inventory={'lib/apk':{'type':'directory'},'lib/apk/db/installed':{'type':'file'}};retained={'lib/apk/db/installed':b'old'}
        m=tarfile.TarInfo('lib/apk');m.type=tarfile.SYMTYPE;m.linkname='/new-apk'
        q.record_candidate_member(None,m,inventory,retained)
        self.assertEqual(set(inventory),{'lib/apk'});self.assertFalse(retained)
    def test_whiteout_archive_order_does_not_delete_new_layer_file(self):
        for opaque in (False,True):
            results=[]
            for whiteout_first in (False,True):
                raw=io.BytesIO();file=tarfile.TarInfo('lib/apk/db/installed');file.size=3
                whiteout=tarfile.TarInfo('lib/apk/db/'+('.wh..wh..opq' if opaque else '.wh.installed'))
                order=[whiteout,file] if whiteout_first else [file,whiteout]
                with tarfile.open(fileobj=raw,mode='w') as a:
                    for m in order:a.addfile(m,io.BytesIO(b'new') if m is file else None)
                inventory={'lib/apk/db/installed':{'type':'file'},'lib/apk/db/old':{'type':'file'}};retained={'lib/apk/db/installed':b'old'}
                with tarfile.open(fileobj=io.BytesIO(raw.getvalue()),mode='r:') as a:
                    for m in q.candidate_layer_members(a,inventory,retained):q.record_candidate_member(a,m,inventory,retained)
                self.assertEqual(retained['lib/apk/db/installed'],b'new');results.append((inventory,retained))
            self.assertEqual(results[0],results[1])
class PriorBlockedEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.config=json.loads(Path('config/runtime-base-prior-blocked.json').read_text())
        self.prior=json.loads(self.config['reports']['amd64']['raw'])
        self.inputs=dict(self.prior['inputs'])
    def test_exact_old_negative_evidence_retains_all_unknown_rows_and_dates(self):
        for arch in ('amd64','arm64'):
            original=json.loads(self.config['reports'][arch]['raw'])
            result=q.validate_prior_blocked_base(self.config,arch,original['inputs'])
            self.assertEqual(result,original)
            self.assertEqual(result['blockingFindingCount'],len(result['findings'])+result['unpublishedFindingCount'])
            self.assertFalse(result['admitted']);self.assertEqual(result['runtime'],'NOT_EXECUTED')
    def test_changed_material_refuses_without_acquisition(self):
        for name in self.inputs:
            changed=dict(self.inputs);changed[name]='0'*64
            with self.subTest(name=name),patch.object(q,'request',side_effect=AssertionError('network forbidden')),self.assertRaisesRegex(ValueError,'PRIOR_MATERIAL_CHANGED'):
                q.validate_prior_blocked_base(self.config,'amd64',changed)
    def test_missing_material_refuses(self):
        self.inputs.pop('pnpm-lock.yaml')
        with self.assertRaisesRegex(ValueError,'PRIOR_MATERIAL_CHANGED'):q.validate_prior_blocked_base(self.config,'amd64',self.inputs)
    def test_unassessed_architecture_refuses(self):
        with self.assertRaisesRegex(ValueError,'PRIOR_ARCH_INVALID'):q.validate_prior_blocked_base(self.config,'riscv64',self.inputs)
    def test_wrong_prior_identity_refuses(self):
        self.config['priorRun']='1'
        with self.assertRaisesRegex(ValueError,'PRIOR_IDENTITY_INVALID'):q.validate_prior_blocked_base(self.config,'amd64',self.inputs)
    def test_truncated_or_substituted_report_refuses(self):
        for value in ('{',self.config['reports']['amd64']['raw']+' '):
            self.config['reports']['amd64']['raw']=value
            with self.assertRaisesRegex(ValueError,'PRIOR_REPORT_SUBSTITUTED'):q.validate_prior_blocked_base(self.config,'amd64',self.inputs)
    def test_cross_architecture_report_substitution_refuses(self):
        self.config['reports']['amd64']=self.config['reports']['arm64']
        with self.assertRaisesRegex(ValueError,'PRIOR_REPORT_SUBSTITUTED'):q.validate_prior_blocked_base(self.config,'amd64',self.inputs)
    def test_retained_refusal_caller_cannot_fall_back_to_scan(self):
        with patch.object(q,'retain_prior_blocked_base',return_value=1) as retained,patch.object(q,'inspect_runtime_base',side_effect=AssertionError('rescan forbidden')),patch.object(q,'request',side_effect=AssertionError('network forbidden')):
            self.assertEqual(q.main(['--retain-prior-block']),1);retained.assert_called_once_with()
    def test_actual_prior_git_producer_bytes_and_substitution(self):
        raw=subprocess.check_output(['git','show',q.PRIOR_BASE_SOURCE+':scripts/portable/backend-build-scan.py'])
        q.validate_prior_producer(self.config,raw)
        with self.assertRaisesRegex(ValueError,'PRIOR_PRODUCER_SUBSTITUTED'):q.validate_prior_producer(self.config,raw+b' ')

class PriorRetentionWindow5ATests(unittest.TestCase):
    source = 'a' * 40

    def event(self, when='2026-10-11T05:00:00Z'):
        repo = {'full_name': 'vsairohith67/nalanda-school-erp'}
        return {'action': 'synchronize', 'number': 28, 'pull_request': {'number': 28, 'updated_at': when, 'head': {'sha': self.source, 'ref': 'release/recovery-integration-1a', 'repo': repo}, 'base': {'repo': repo}}}

    def select(self, event, arch='amd64', *, retention_only=True, environment=None):
        env = {'BASE_CANDIDATE_ID': 'official-node-alpine324', 'GITHUB_EVENT_NAME': 'pull_request', 'GITHUB_RUN_ATTEMPT': '1', 'GITHUB_EVENT_PATH': 'synthetic-event.json'}
        env.update(environment or {})
        def committed(args):
            self.assertEqual(args[:2], ['git', 'show'])
            self.assertTrue(args[2].startswith(self.source + ':config/'))
            return Path(args[2].split(':', 1)[1]).read_bytes()
        with patch.dict(q.os.environ, env, clear=True), patch.object(q.subprocess, 'check_output', side_effect=committed), patch.object(q, 'read_json', return_value=event), patch.object(q, 'request', side_effect=AssertionError('NETWORK_NOT_PERMITTED')):
            return q.selected_base_candidate(self.source, arch, retention_only=retention_only)

    def test_current_retention_boundaries_both_architectures_without_acquisition(self):
        for arch in ('amd64', 'arm64'):
            for when in ('2026-10-11T03:10:00.961Z', '2026-10-12T00:00:00Z', '2026-11-01T00:00:00Z'):
                with self.subTest(arch=arch, when=when):
                    result = self.select(self.event(when), arch)
                    self.assertEqual(result['id'], 'official-node-alpine324')
                    self.assertTrue(result['candidateOnly'])
                    self.assertFalse(result['productionCompatible'])

    def test_current_retention_never_reopens_normal_acquisition(self):
        with self.assertRaisesRegex(ValueError, 'BASE_CANDIDATE_EVENT_OUTSIDE_WINDOW'):
            self.select(self.event(), retention_only=False)

    def test_consumed_or_outside_retention_events_refused(self):
        for when in ('2026-10-09T05:00:00Z', '2026-10-11T03:10:00.960Z'):
            with self.subTest(when=when), self.assertRaisesRegex(ValueError, 'BASE_CANDIDATE_EVENT_OUTSIDE_WINDOW'):
                self.select(self.event(when))

    def test_retention_does_not_admit_retry_dispatch_fork_or_other_source(self):
        for changed in ({'GITHUB_RUN_ATTEMPT': '2'}, {'GITHUB_EVENT_NAME': 'workflow_dispatch'}):
            with self.subTest(changed=changed), self.assertRaisesRegex(ValueError, 'BASE_CANDIDATE_EVENT_REQUIRED'):
                self.select(self.event(), environment=changed)
        for field, value in (('sha', 'b' * 40), ('ref', 'main'), ('repo', {'full_name': 'foreign/fork'})):
            event = self.event(); event['pull_request']['head'][field] = value
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, 'BASE_CANDIDATE_EVENT_IDENTITY'):
                self.select(event)
        event = self.event(); event['action'] = 'opened'
        with self.assertRaisesRegex(ValueError, 'BASE_CANDIDATE_EVENT_IDENTITY'):
            self.select(event)

    def test_retention_window_bytes_and_commit_identity_are_exact(self):
        raw = Path('config/current-candidate-qualification-5a-window.json').read_bytes()
        with patch.object(q.subprocess, 'check_output', return_value=raw + b' '), self.assertRaisesRegex(ValueError, 'PRIOR_RETENTION_WINDOW_UNCOMMITTED'):
            q.prior_retention_window(self.source)
        with patch.object(q.subprocess, 'check_output', return_value=raw), patch.object(q, 'sha', return_value='0' * 64), self.assertRaisesRegex(ValueError, 'PRIOR_RETENTION_WINDOW_CHANGED'):
            q.prior_retention_window(self.source)


class PublicPreflightDiagnosticTests(unittest.TestCase):
    generic = ('BUILD_SCAN_ONLY_NOT_ADMITTED_PREFLIGHT_REFUSED',)

    def test_real_candidate_guard_emits_only_fixed_id_after_generic_marker(self):
        with patch.dict(q.os.environ, {'BASE_CANDIDATE_ID': 'fixture-unknown'}, clear=True):
            try:
                q.selected_base_candidate('a' * 40, 'amd64', retention_only=True)
            except ValueError as error:
                lines = q.preflight_refusal_lines(error)
            else:
                self.fail('candidate guard did not refuse')
        self.assertEqual(lines, self.generic + ('BUILD_SCAN_PREFLIGHT_GUARD=BASE_CANDIDATE_UNKNOWN',))

    def test_real_changed_material_guard_reports_fixed_id_without_new_acquisition(self):
        config = json.loads(Path('config/runtime-base-prior-blocked.json').read_text())
        inputs = dict(json.loads(config['reports']['amd64']['raw'])['inputs'])
        inputs['pnpm-lock.yaml'] = '0' * 64
        with patch.object(q, 'request', side_effect=AssertionError('NETWORK_FORBIDDEN')):
            try:
                q.validate_prior_blocked_base(config, 'amd64', inputs)
            except ValueError as error:
                lines = q.preflight_refusal_lines(error)
            else:
                self.fail('changed material did not refuse')
        self.assertEqual(lines, self.generic + ('BUILD_SCAN_PREFLIGHT_GUARD=PRIOR_MATERIAL_CHANGED',))
        self.assertNotIn(inputs['pnpm-lock.yaml'], ''.join(lines))

    def test_existing_check_guard_type_and_fixed_output_are_preserved(self):
        try:
            q.check(False, 'HOST_UNSAFE')
        except ValueError as error:
            self.assertIs(type(error), ValueError)
            self.assertEqual(q.preflight_refusal_lines(error), self.generic + ('BUILD_SCAN_PREFLIGHT_GUARD=HOST_UNSAFE',))
        else:
            self.fail('guard did not refuse')

    def test_unknown_and_private_exception_arguments_stay_generic(self):
        private = 'fixture-private-path fixture-private-token fixture-private-hash'
        errors = [ValueError(private), ValueError('UNKNOWN_PROGRAM_GUARD'),
                  ValueError('HOST_UNSAFE\n' + private), ValueError('HOST_UNSAFE', private),
                  RuntimeError('HOST_UNSAFE'), OSError(private), ValueError()]
        for error in errors:
            with self.subTest(kind=type(error).__name__):
                self.assertEqual(q.preflight_refusal_lines(error), self.generic)

    def test_non_plain_string_arguments_are_never_coerced(self):
        class PrivateObject:
            def __str__(self):
                raise AssertionError('PRIVATE_OBJECT_STRINGIFIED')
        class PrivateString(str):
            def __str__(self):
                raise AssertionError('PRIVATE_STRING_STRINGIFIED')
        for argument in (PrivateObject(), PrivateString('HOST_UNSAFE')):
            self.assertEqual(q.preflight_refusal_lines(ValueError(argument)), self.generic)

    def test_exception_subclasses_are_never_stringified_or_trusted(self):
        class PrivateValueError(ValueError):
            def __str__(self):
                raise AssertionError('PRIVATE_EXCEPTION_STRINGIFIED')
        self.assertEqual(q.preflight_refusal_lines(PrivateValueError('HOST_UNSAFE')), self.generic)

    def test_formatter_cannot_touch_files_processes_or_network(self):
        forbidden = AssertionError('DIAGNOSTIC_IO_FORBIDDEN')
        with patch('builtins.open', side_effect=forbidden), patch.object(q, 'write', side_effect=forbidden), \
                patch.object(q, 'request', side_effect=forbidden), patch.object(q.subprocess, 'Popen', side_effect=forbidden), \
                patch.object(q.subprocess, 'check_output', side_effect=forbidden):
            self.assertEqual(q.preflight_refusal_lines(ValueError('PRIOR_MATERIAL_CHANGED')),
                             self.generic + ('BUILD_SCAN_PREFLIGHT_GUARD=PRIOR_MATERIAL_CHANGED',))
            self.assertEqual(q.preflight_refusal_lines(ValueError('fixture-private')), self.generic)

class NativeArchitectureRegistrationTests(unittest.TestCase):
    def test_fixed_registration_names_only(self):
        self.assertEqual(q.production_registration_filename('amd64'), 'product-trust-registration-amd64.json')
        self.assertEqual(q.production_registration_filename('arm64'), 'product-trust-registration-arm64.json')

    def test_unknown_or_path_like_registration_architecture_refuses(self):
        for architecture in ('', 'x64', 'ARM64', '../arm64', 'constructor', None, []):
            with self.subTest(architecture=architecture), self.assertRaisesRegex(ValueError, 'PRODUCTION_ARCHITECTURE_MISMATCH'):
                q.production_registration_filename(architecture)

    def run_fixture(self, architecture, registration=None, machine=None, committed=None):
        import os
        # Owned disposable public fixtures only; no accepted key/custody or child.
        env={'GITHUB_ACTIONS':'true','RUNNER_ENVIRONMENT':'github-hosted','RUNNER_OS':'Linux','GITHUB_REPOSITORY':'vsairohith67/nalanda-school-erp','PORTABLE_CI_EXCEPTION':'OWNER_AUTHORIZED','EXPECTED_SHA':'a'*40,'TARGET_ARCHITECTURE':architecture,'GITHUB_RUN_ID':'1','GITHUB_RUN_ATTEMPT':'1','GITHUB_JOB':'backend-build-scan'}
        with tempfile.TemporaryDirectory() as t:
            fixture=Path(t)/'public-registration-source';fixture.mkdir()
            for target in ('amd64','arm64'):
                (fixture/q.production_registration_filename(target)).write_text('null\n', encoding='utf8')
            # Deliberately non-null legacy data must never become a fallback.
            (fixture/'product-trust-registration.json').write_text('{"PRIVATE_FIXTURE_MARKER":"LEGACY_MUST_NOT_BE_READ"}\n', encoding='utf8')
            selected=q.production_registration_filename(architecture)
            if registration is not None:
                (fixture/selected).write_text(json.dumps(registration)+'\n', encoding='utf8')
            selected_bytes=(fixture/selected).read_bytes()
            seen=[]
            def git(arguments):
                seen.append(arguments)
                if arguments==['git','rev-parse','HEAD']:return b'a'*40
                if arguments==['git','status','--porcelain']:return b''
                if arguments==['git','show','a'*40+':scripts/portable/'+selected]:
                    return selected_bytes if committed is None else committed
                raise AssertionError('UNEXPECTED_GIT_OR_SHARED_REGISTRATION_READ')
            previous=Path.cwd()
            try:
                os.chdir(t)
                with patch.dict(q.os.environ,env,clear=True),patch.object(q,'__file__',str(fixture/'backend-build-scan.py')),patch.object(q.platform,'system',return_value='Linux'),patch.object(q.platform,'machine',return_value=machine or {'amd64':'x86_64','arm64':'aarch64'}[architecture]),patch.object(q.os,'getuid',return_value=1000,create=True),patch.object(q.subprocess,'check_output',side_effect=git),patch.object(q.subprocess,'Popen',side_effect=AssertionError('CHILD_FORBIDDEN')),patch.object(q,'request',side_effect=AssertionError('NETWORK_FORBIDDEN')):
                    result=q.run()
                return result,json.loads(Path('backend-build-scan-result.json').read_bytes()),seen
            finally:
                os.chdir(previous)

    def test_both_null_registrations_refuse_without_legacy_fallback_or_child(self):
        for architecture in ('amd64','arm64'):
            with self.subTest(architecture=architecture):
                code,result,seen=self.run_fixture(architecture)
                self.assertEqual(code,1)
                self.assertEqual(result['architecture'],architecture)
                self.assertEqual(result['result'],'PRODUCTION_INPUT_TRUST_UNREGISTERED')
                self.assertEqual(result['processes'],[])
                self.assertEqual(result['product'],'NOT_BUILT')
                self.assertFalse(result['admitted'])
                self.assertFalse(result['releaseCleared'])
                self.assertFalse(any(a[:2]==['git','show'] for a in seen))

    def test_spoofed_target_cannot_choose_another_native_registration(self):
        with self.assertRaisesRegex(ValueError,'SOURCE_OR_NATIVE_ARCHITECTURE_INVALID'):
            self.run_fixture('arm64',machine='x86_64')

    def test_cross_architecture_registration_refuses_before_custody_or_child(self):
        for architecture,other in (('amd64','arm64'),('arm64','amd64')):
            with self.subTest(architecture=architecture),self.assertRaisesRegex(ValueError,'PRODUCTION_REGISTRATION_ARCHITECTURE_MISMATCH'):
                self.run_fixture(architecture,{'contract':'NALANDA_BUILD_AUTHORITY_V2','architecture':other})

    def test_legacy_contract_cannot_supply_a_native_bootstrap(self):
        with self.assertRaisesRegex(ValueError,'PRODUCTION_REGISTRATION_INVALID'):
            self.run_fixture('amd64',{'contract':'NALANDA_BUILD_AUTHORITY_V1','architecture':'amd64'})

    def test_selected_registration_is_bound_to_its_exact_committed_file(self):
        with self.assertRaisesRegex(ValueError,'PRODUCTION_REGISTRATION_CHANGED'):
            self.run_fixture('amd64',{'contract':'NALANDA_BUILD_AUTHORITY_V2','architecture':'amd64'},committed=b'null\n')

class AlpineEventTests(unittest.TestCase):
    source = 'a' * 40
    parent = '8acd1a959dc4cc27a82566f465858d3d7c03d680'
    repository = 'vsairohith67/nalanda-school-erp'
    start = '2026-12-12T15:45:09Z'
    end = '2026-12-13T15:40:00Z'

    @staticmethod
    def utc(value):
        from datetime import datetime
        return datetime.fromisoformat(value.replace('Z', '+00:00'))

    def event(self, updated='2026-12-12T16:00:00Z'):
        return {
            'action': 'synchronize', 'number': 28, 'before': self.parent, 'after': self.source,
            'pull_request': {
                'number': 28, 'updated_at': updated,
                'head': {'sha': self.source, 'ref': 'release/recovery-integration-1a',
                         'repo': {'full_name': self.repository}},
                'base': {'ref': 'main', 'repo': {'full_name': self.repository}},
            },
        }

    def setUp(self):
        self.now = self.utc('2026-12-12T16:00:10Z')

    def test_exact_synchronize_is_accepted(self):
        self.assertIsNone(q.check_alpine_event(self.event(), self.source, self.parent, self.now))

    def test_event_and_pull_request_substitutions_are_refused(self):
        for path, value in (
            ('action', 'reopened'), ('number', 29), ('pull_request.number', 29),
            ('before', 'b' * 40), ('after', 'b' * 40), ('pull_request.head.sha', 'b' * 40),
            ('pull_request.head.ref', 'main'), ('pull_request.base.ref', 'staging'),
            ('pull_request.head.repo.full_name', 'fork/nalanda-school-erp'),
            ('pull_request.base.repo.full_name', 'fork/nalanda-school-erp'),
        ):
            event = self.event()
            target = event
            *keys, last = path.split('.')
            for key in keys:
                target = target[key]
            target[last] = value
            with self.subTest(path=path), self.assertRaises(ValueError):
                q.check_alpine_event(event, self.source, self.parent, self.now)

    def test_coordinated_before_and_parent_substitution_is_refused(self):
        event = self.event()
        event['before'] = 'c' * 40
        with self.assertRaises(ValueError):
            q.check_alpine_event(event, self.source, event['before'], self.now)

    def test_checkout_must_match_the_new_head(self):
        with self.assertRaises(ValueError):
            q.check_alpine_event(self.event(), 'd' * 40, self.parent, self.now)

    def test_checkout_requires_one_exact_parent(self):
        for parent in ('', 'b' * 40, self.parent + ' ' + 'b' * 40, self.parent + '\n' + 'b' * 40):
            with self.subTest(parent=parent), self.assertRaises(ValueError):
                q.check_alpine_event(self.event(), self.source, parent, self.now)

    def test_start_inclusive_and_last_second_accepted(self):
        for when in (self.start, '2026-12-13T15:39:59Z'):
            with self.subTest(when=when):
                self.assertIsNone(q.check_alpine_event(self.event(when), self.source,
                                                       self.parent, self.utc(when)))

    def test_event_time_outside_window_refused_with_current_clock_in_window(self):
        for when in ('2026-12-12T15:45:08Z', self.end, '2026-12-13T15:40:01Z'):
            with self.subTest(when=when), self.assertRaises(ValueError):
                q.check_alpine_event(self.event(when), self.source, self.parent, self.now)

    def test_current_clock_outside_window_refused_with_event_in_window(self):
        for when in ('2026-12-12T15:45:08Z', self.end, '2026-12-13T15:40:01Z'):
            with self.subTest(when=when), self.assertRaises(ValueError):
                q.check_alpine_event(self.event(), self.source, self.parent, self.utc(when))

class AlpineMetadataTests(unittest.TestCase):
    def metadata(self, arch):
        pin = q.ALPINE_PINS[arch]
        oci = 'application/vnd.oci.image.'
        def desc(kind, digest, size=123):
            return dict(mediaType=oci+kind, digest=digest, size=size)
        platform = dict(architecture=arch, os='linux')
        if arch == 'arm64':
            platform['variant'] = 'v8'
        row = dict(desc('manifest.v1+json', pin['manifest']), platform=platform,
                   annotations={'org.opencontainers.image.revision':q.ALPINE_REVISION})
        index = dict(schemaVersion=2, mediaType=oci+'index.v1+json', manifests=[row])
        layers = [desc('layer.v1.tar+gzip', value, 1) for value in pin['layers']]
        layers[0]['size'] = pin['size'] - 3
        manifest = dict(schemaVersion=2, mediaType=oci+'manifest.v1+json',
                        config=desc('config.v1+json', pin['config']), layers=layers)
        config = dict(architecture=arch, os='linux', rootfs=dict(type='layers', diff_ids=list(pin['layers'])),
                      config=dict(Cmd=['node'], Entrypoint=['docker-entrypoint.sh'], Env=['NODE_VERSION=24.24.0']))
        return index, row, manifest, config

    def test_native_metadata_shapes(self):
        for arch in ['amd64','arm64']:
            self.assertIsNone(q.alpine_metadata(arch, *self.metadata(arch)))

    def test_layer_and_config_changes_are_refused(self):
        for mutate in (
            lambda r,m,c:r.update(digest=q.ALPINE_INDEX),
            lambda r,m,c:r['platform'].update(variant='v7'),
            lambda r,m,c:m['config'].update(digest=q.ALPINE_PINS['amd64']['config']),
            lambda r,m,c:m['layers'].reverse(),
            lambda r,m,c:m['layers'][0].update(size=1),
            lambda r,m,c:m['layers'][1].update(urls=['other']),
            lambda r,m,c:c['rootfs']['diff_ids'].pop(),
            lambda r,m,c:c['config']['Env'].append('NODE_VERSION=24.21.0'),
            lambda r,m,c:c['config'].update(Cmd=['other'])
        ):
            index,row,manifest,config = self.metadata('arm64')
            mutate(row,manifest,config)
            with self.assertRaises(ValueError):
                q.alpine_metadata('arm64',index,row,manifest,config)

    def test_dispatch_and_retry_stop_before_acquisition(self):
        for name, value in [('GITHUB_EVENT_NAME','workflow_dispatch'),('GITHUB_RUN_ATTEMPT','2'),
                            ('GITHUB_WORKFLOW_REF','other'),('BASE_CANDIDATE_ID','other')]:
            env = dict(GITHUB_EVENT_NAME='pull_request', GITHUB_RUN_ATTEMPT='1', BASE_CANDIDATE_ID='official-node-alpine325',
                       GITHUB_WORKFLOW_REF='vsairohith67/nalanda-school-erp/.github/workflows/portable-staging-foundation.yml@refs/pull/28/merge')
            env[name] = value
            with patch.dict(q.os.environ, env, clear=True), patch.object(q.subprocess,'check_output') as git, self.assertRaises(ValueError):
                q.alpine_assessment('a'*40, 'amd64')
            git.assert_not_called()

    def test_separate_command_never_falls_back_to_product(self):
        with patch.object(q,'inspect_runtime_base',return_value=1) as inspect, patch.object(q,'run') as product:
            self.assertEqual(q.main(['--assess-alpine-325']), 1)
            inspect.assert_called_once_with(replacement=True)
            product.assert_not_called()

    def test_assessment_requires_identified_first_event(self):
        workflow=Path('.github/workflows/portable-staging-foundation.yml').read_text()
        self.assertEqual(workflow.count('python3 scripts/portable/backend-build-scan.py --assess-alpine-325'),1)
        self.assertIn("github.event.before == '"+q.ALPINE_PARENT+"'",workflow)
        self.assertIn("github.run_attempt == '1'",workflow)
        self.assertIn('if: ' + '$' + '{{ false }}',workflow)


class AlpineOriginTests(unittest.TestCase):
    npm = '/usr/local/lib/node_modules/npm'
    yarn = '/opt/yarn-v1.22.22'

    def trivy(self, target, **match):
        return q.finding_origin('trivy', {'Class':'lang-pkgs', 'Target':target}, match)

    def grype(self, *locations):
        return q.finding_origin('grype', {}, {'artifact':{'locations':list(locations)}})

    def test_image_paths_and_exact_roots(self):
        for root, group in [(self.npm,'npm_bundle'),(self.yarn,'yarn_bundle')]:
            for path in [root, root.lstrip('/') + '/node_modules/@scope/pkg/package.json']:
                with self.subTest(path=path):
                    self.assertEqual(self.trivy(path), group)
                    self.assertEqual(self.trivy('Node.js', PkgPath=path), group)
                    self.assertEqual(self.grype({'path':path}), group)

    def test_agreeing_paths(self):
        package = self.npm + '/node_modules/example/package.json'
        self.assertEqual(self.trivy(self.npm, PkgPath=package), 'npm_bundle')
        self.assertEqual(self.grype({'path':self.npm, 'accessPath':package},
                                   {'path':package}), 'npm_bundle')

    def test_lookalikes_and_package_names_are_not_evidence(self):
        for path in [self.npm+'-copy/a', self.yarn+'0/b', '/other'+self.npm,
                     '/usr/local/lib/node_modules/NPM', '/app/node_modules/npm/package.json']:
            with self.subTest(path=path):
                self.assertEqual(self.trivy(path, PkgName='npm'), 'other')
                self.assertEqual(self.grype({'path':path}), 'other')
        self.assertEqual(self.trivy('Node.js', PkgName='npm'), 'ambiguous')

    def test_invalid_paths_remain_ambiguous(self):
        for bad in [None, [], {}, 1, '', '//opt/yarn-v1.22.22', 'C:/a', './opt/yarn-v1.22.22',
                    self.npm + '/', self.npm + '//a', self.npm + '/./x', self.npm + '/../x',
                    self.npm + '/%2e%2e/x', self.npm + '/a\\b', self.npm + '/a\nx',
                    self.npm + '/a\x00x', self.npm + '/' + 'a'*256, '/a'*2049]:
            with self.subTest(value=type(bad).__name__):
                self.assertEqual(self.trivy('Node.js', PkgPath=bad), 'ambiguous')
                self.assertEqual(self.trivy(bad, PkgPath=self.npm), 'ambiguous')
                self.assertEqual(self.grype({'path':bad}), 'ambiguous')

    def test_conflicting_locations_stay_ambiguous_in_both_orders(self):
        for left,right in [(self.npm,self.yarn), (self.yarn,'/app/a'), (self.npm,'../x')]:
            for a,b in [(left,right),(right,left)]:
                self.assertEqual(self.trivy(a, PkgPath=b), 'ambiguous')
                self.assertEqual(self.grype({'path':a},{'path':b}), 'ambiguous')
                self.assertEqual(self.grype({'path':a,'accessPath':b}), 'ambiguous')

    def test_unknown_or_malformed_sources(self):
        for tool,report,match in [('unknown',{},{}), ('trivy',None,{}), ('trivy',{},None),
                                  ('trivy',{}, {'PkgPath':self.npm}), ('grype',{},{}),
                                  ('grype',{}, {'artifact':{'locations':self.yarn}})]:
            self.assertEqual(q.finding_origin(tool, report, match), 'ambiguous')
        self.assertEqual(self.grype(), 'ambiguous')
        self.assertEqual(self.grype({'accessPath':self.npm}), 'ambiguous')
        self.assertEqual(self.grype({'path':self.npm}, None), 'ambiguous')
        self.assertEqual(self.grype(*([{'path':self.npm}]*257)), 'ambiguous')

class AlpinePublicInventoryTests(unittest.TestCase):
    prefix = 'usr/local/lib/node_modules/npm/'
    nested = 'node_modules/@example/lib/package.json'
    marker = 'node_modules/@example/lib/dist/esm/package.json'

    def setUp(self):
        import hashlib
        files = {
            self.nested: b'{"name":"@example/lib","version":"1.2.3"}\n',
            'package.json': b'{"name":"npm","version":"11.21.3"}\n',
            self.marker: b'{"type":"module"}\n',
        }
        mapping = bytearray()
        self.inventory, self.retained = {}, {}
        for relative in sorted(files):
            raw = files[relative]
            blob = b'blob ' + str(len(raw)).encode('ascii') + b'\0' + raw
            mapping.extend(relative.encode('utf-8') + b'\0' + hashlib.sha1(blob).hexdigest().encode('ascii') + b'\n')
            path = self.prefix + relative
            self.inventory[path] = dict(type='file', sha256=q.sha(raw))
            self.retained[path] = raw
        self.pin = hashlib.sha256(mapping).hexdigest()
        self.count = len(files)

    def synthetic_pairs(self):
        with patch.object(q, 'PUBLIC_NPM_MAPPING', self.pin), patch.object(q, 'PUBLIC_NPM_COUNT', self.count):
            return q.public_npm_pairs(self.inventory, self.retained)

    def test_exact_mapping_exposes_only_named_manifests(self):
        self.assertEqual(self.synthetic_pairs(), {('npm', '11.21.3'), ('@example/lib', '1.2.3')})

    def test_real_public_pins_reject_synthetic_inventory(self):
        self.assertEqual(q.public_npm_pairs(self.inventory, self.retained), set())

    def test_byte_change_in_unnamed_marker_withholds_every_pair(self):
        path = self.prefix + self.marker
        self.retained[path] += b'\n'
        self.inventory[path]['sha256'] = q.sha(self.retained[path])
        self.assertEqual(self.synthetic_pairs(), set())

    def test_unexpected_manifest_withholds_every_pair(self):
        path = self.prefix + 'node_modules/extra/package.json'
        raw = b'{"name":"extra","version":"1.0.0"}'
        self.inventory[path] = dict(type='file', sha256=q.sha(raw))
        self.retained[path] = raw
        self.assertEqual(self.synthetic_pairs(), set())

    def test_missing_manifest_withholds_every_pair(self):
        path = self.prefix + self.nested
        del self.inventory[path]
        del self.retained[path]
        self.assertEqual(self.synthetic_pairs(), set())

    def test_nonregular_manifest_cannot_use_stale_retained_bytes(self):
        self.inventory[self.prefix + self.nested]['type'] = 'link'
        try:
            pairs = self.synthetic_pairs()
        except ValueError:
            return
        self.assertEqual(pairs, set())

class AlpineAssessment325Tests(unittest.TestCase):
    def test_vendored_npm_visible_only_with_both_proofs(self):
        name,version='known-lib','2.0.0'
        row=('grype','CVE-2026-12345',name,version,'HIGH')
        for origin,pairs,visible in [('npm_bundle',{(name,version)},1),('other',{(name,version)},0),
                                     ('ambiguous',{(name,version)},0),('npm_bundle',set(),0),
                                     ('npm_bundle',{(name,'3.0.0')},0)]:
            summary={}
            q.assess_alpine_rows(summary,[row],['language'],[(origin,'manifest')],{},
                                 {'manifest':next(iter(pairs))} if pairs else {})
            self.assertEqual(len(summary['findings']),visible)
            self.assertEqual(summary['unpublishedFindingCount'],1-visible)
            self.assertEqual(summary['nonApkOrigins'][origin],1)
            if not visible:
                self.assertNotIn(name,json.dumps(summary))
            q.finish_input_inspection(summary,[row])
            self.assertEqual(summary['base'],'BLOCKING_FINDINGS_CONFIRMED')

    def test_apk_target_match_does_not_hide_residual_advisory(self):
        summary={}
        row=('trivy','CVE-2026-4738','zlib','1.4-r0','CRITICAL')
        q.assess_alpine_rows(summary,[row],['os'],[('other','apk')],dict(q.APK_TARGETS),{})
        self.assertEqual(summary['priorAdvisoryRows'],1)
        self.assertEqual(len(summary['targetPackageMatches']),6)
        self.assertTrue(all(summary['targetPackageMatches'].values()))
        self.assertEqual(summary['findings'][0]['advisory'],row[1])

    def test_arbiter_counts_every_row_without_disclosing_private_fields(self):
        t,g,s,d,e,m=QualificationTests().fixtures()
        t['Results'].append(dict(Class='lang-pkgs',Target='Node.js',Vulnerabilities=[
            dict(Severity='LOW'),dict(PkgName='private-name',PkgPath='/usr/local/lib/node_modules/npm/package.json',
                                    InstalledVersion='private-version',Severity='HIGH',VulnerabilityID='private-id')]))
        g['ignoredMatches']=[dict(vulnerability={'severity':'Unknown'},
            artifact={'type':'npm','name':'private-name','version':'2','locations':[{'path':'/opt/yarn-v1.22.22/lib/package.json'}]})]
        origins=[];classes=[]
        rows=q.scanner_policy(t,g,s,d,e,m,categories=classes,origins=origins)
        self.assertEqual(rows,q.scanner_policy(t,g,s,d,e,m))
        self.assertEqual(origins,[('npm_bundle',None),('yarn_bundle',None)])
        summary={}
        q.assess_alpine_rows(summary,rows,classes,origins,{},{})
        self.assertNotIn('private-',json.dumps(summary))
        self.assertEqual(summary['unpublishedFindingCount'],2)
        self.assertEqual(summary['withheldCounts']['trivy']['language'],1)
        self.assertEqual(summary['withheldCounts']['grype']['language'],1)
        self.assertFalse(any(summary['targetPackageMatches'].values()))

    def test_retention_requires_bounded_regular_final_file(self):
        raw=b'{"name":"abc","version":"2.3.0"}'
        name=q.NPM_ROOT+'package.json'
        layer=MagicMock();layer.extractfile.return_value=io.BytesIO(raw)
        item=tarfile.TarInfo(name);item.size=len(raw)
        inventory={};retained={}
        q.record_candidate_member(layer,item,inventory,retained)
        self.assertEqual(retained[name],raw)
        q.record_candidate_member(layer,tarfile.TarInfo(q.NPM_ROOT+'.wh.package.json'),inventory,retained)
        self.assertNotIn(name,retained)

    def test_unmapped_versions_and_unapproved_advisory_stay_private(self):
        summary={}
        row=('trivy','private-advisory','known','1','HIGH')
        q.assess_alpine_rows(summary,[row],['language'],[('npm_bundle','manifest')],{}, {'manifest':('known','1')})
        self.assertEqual(summary['findings'],[])
        self.assertNotIn('private-advisory',json.dumps(summary))
        self.assertEqual(summary['unpublishedFindingCount'],1)

    def test_changed_candidate_selector_is_scoped_to_the_new_command(self):
        workflow=Path('.github/workflows/portable-staging-foundation.yml').read_text()
        self.assertEqual(workflow.count('BASE_CANDIDATE_ID: official-node-alpine325'),1)
        self.assertEqual(workflow.count('BASE_CANDIDATE_ID: official-node-alpine324'),1)
        self.assertIn('BASE_CANDIDATE_ID: official-node-alpine325\n        run: python3 scripts/portable/backend-build-scan.py --assess-alpine-325',workflow)

class AlpineIdentityTests(unittest.TestCase):
    def test_npm_path_is_specific_to_ecosystem_and_file(self):
        path = q.NPM_ROOT+'node_modules/pkg/package.json'
        report = dict(Class='lang-pkgs',Type='node-pkg',Target='Node.js')
        self.assertEqual(q.finding_evidence('trivy',report,dict(PkgPath=path)),path)
        self.assertIsNone(q.finding_evidence('trivy',dict(report,Type='python-pkg'),dict(PkgPath=path)))
        self.assertIsNone(q.finding_evidence('trivy',dict(report,Target=q.NPM_ROOT+'package.json'),dict(PkgPath=path)))
        self.assertIsNone(q.finding_evidence('trivy',report,dict(PkgPath=path+'/..')))
        artifact = dict(type='npm',locations=[{'path':'/'+path}])
        self.assertEqual(q.finding_evidence('grype',{},dict(artifact=artifact)),path)
        self.assertIsNone(q.finding_evidence('grype',{},dict(artifact=dict(artifact,type='python'))))
        artifact['locations'].append({'path':q.NPM_ROOT+'package.json'})
        self.assertIsNone(q.finding_evidence('grype',{},dict(artifact=artifact)))

    def test_same_pair_in_another_manifest_does_not_qualify(self):
        record={'elsewhere':('p','1')}
        summary={}
        q.assess_alpine_rows(summary,[('grype','CVE-2026-12345','p','1','HIGH')],['language'],
                             [('npm_bundle',q.NPM_ROOT+'package.json')],{},record)
        self.assertEqual(summary['findings'],[])
        self.assertEqual(summary['unpublishedFindingCount'],1)

    def test_unapproved_os_fields_do_not_drop_valid_rows(self):
        trivy = dict(Class='os-pkgs',Type='alpine')
        self.assertEqual(q.finding_evidence('trivy',trivy,{}),'apk')
        self.assertIsNone(q.finding_evidence('trivy',dict(trivy,Type='debian'),{}))
        self.assertIsNone(q.finding_evidence('grype',{},dict(artifact=dict(type='rpm'))))
        rows=[('trivy',advisory,'zlib','1.4-r0','HIGH') for advisory in ['private-id','CVE-2026-4738','CVE-2026-9999']]
        summary={}
        q.assess_alpine_rows(summary,rows,['os']*3,[('other','apk'),('other','apk'),('other',None)],q.APK_TARGETS,{})
        self.assertEqual([r['advisory'] for r in summary['findings']],['CVE-2026-4738'])
        self.assertEqual(summary['unpublishedFindingCount'],2)
        self.assertNotIn('private-id',json.dumps(summary))


if __name__=='__main__':unittest.main()
