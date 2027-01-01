// Run from the repository root. The line ranges below are specific to 723e62c4.
const fromRoot = require('node:module').createRequire(process.cwd()+'/package.json')
const fs=require('node:fs')
const assert=require('node:assert/strict')
const git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim()
assert.equal(git('hash-object','app/components/dashboard/SaaSLayout.tsx'),'3dbc82d1c11889f573f952814c794339f67c7d8c')
const s=fs.readFileSync("app/components/dashboard/SaaSLayout.tsx","utf8").split("\n"), lines=(a,b)=>s.slice(a-1,b).join("\n")
const src=`import {useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {MemoryRouter,useLocation,useNavigate,Link} from 'react-router'
import {LifeBuoy,BookOpen,MailPlus} from 'lucide-react'
import * as Popover from '@radix-ui/react-popover'
import {ProductTour} from './app/components/dashboard/ProductTour'
import {userAreaEn,userAreaFr} from './app/lib/i18n/catalogs/user-area'
import i18n from 'i18next'
import {useTranslation,initReactI18next} from 'react-i18next'
${lines(2548,2630)}
function Fixture(){
const location=useLocation(),serverSync=false,hideTopBar=false
window.go=useNavigate()
${lines(1147,1150)}
return <><TopBarHelp ${lines(1194,1194)} /><main>{location.pathname}</main>
${lines(1235,1240)}
</>}
i18n.use(initReactI18next).init({lng:window.lang,keySeparator:false,resources:{en:{translation:userAreaEn},fr:{translation:userAreaFr}}}).then(()=>createRoot(document.getElementById("root")).render(<MemoryRouter initialEntries={['/dashboard']}><Fixture/></MemoryRouter>))`
const js=fromRoot('esbuild').buildSync({stdin:{contents:src,resolveDir:process.cwd(),loader:'tsx'},alias:{'~':process.cwd()+'/app'},bundle:true,write:false,jsx:'automatic'}).outputFiles[0].text
; (async()=>{
const {JSDOM}=fromRoot('jsdom'),delay=ms=>new Promise(r=>setTimeout(r,ms))
for(const lang of ['fr','en']){
const {window:w}=new JSDOM('<body><div id="root"></div></body>',{runScripts:'outside-only',pretendToBeVisual:true,url:'https://fixture.invalid/'})
Object.assign(w,{lang,TextEncoder,TextDecoder,ResizeObserver:class{observe(){} unobserve(){} disconnect(){}}})
w.HTMLElement.prototype.scrollIntoView=()=>{}
w.eval(js)
const q=s=>w.document.querySelector(s),tour=()=>q('.vc-product-tour')
await delay(250)
assert.equal(q('main').textContent,'/dashboard')
if(!tour())throw Error('dashboard')
for(const path of ['/mfa-setup?returnTo=test','/projects/new','/mfa-setup/']){
w.go(path);await delay(150)
if(q('main').textContent!==path.split('?')[0]||tour())throw Error('auto')
q('[data-vc-tour-target=help]').click()
await delay(100)
const action=Array.from(w.document.querySelectorAll('button')).find(el=>el.textContent===(lang==='fr'?'Lancer la visite guidée':'Open guided tour'))
action.click()
await delay(150)
if(!tour())throw Error('manual')
assert.equal(q('#vc-product-tour-title').textContent,lang==='fr'?'Parcourez votre espace de travail':'Navigate your workspace')
console.log(lang,path,q('#vc-product-tour-title').textContent,'PASS')
}
w.close()
}
})()
