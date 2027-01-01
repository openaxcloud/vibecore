# Vérification des intitulés du panneau Terminal

Candidat testé `a0eb39d060ee64832ee702b6e4a7fadd9c094918` sur `3478c5f07973c54f628f96364666063b45dbf866`. La base `6df4b33fd6401d8c69c2075796896edd19d70133` conserve #1231 et #1232.

Le correctif touche uniquement deux valeurs de `chatFr` dans `app/lib/i18n/catalogs/chat.ts`. Le nom du panneau devient « Terminal épinglé » et celui du bouton de fermeture « Fermer le panneau Terminal ». Les équivalents anglais restent « Pinned terminal » et « Close terminal panel ».

## Résultats

Les 33 tests de transfert du focus et les 4 cas FR/EN passent sous Vitest 3.2.6 et jsdom. Pour chaque langue, les contrôles vérifient les noms accessibles, l’ouverture, la fermeture et la réouverture. Un clic simulé de détail 0 rend le focus au bouton. Un clic de détail 1 ne le force pas.

Le test extrait les boutons et le gestionnaire de fermeture de BaseChat. Il utilise un état local, une section simplifiée et la sortie fictive EXAMPLE 123. Il ne monte ni l’IDE complet ni un terminal. La lisibilité à l’écran et le focus au clavier physique restent en attente de vérification.

## Reproduction

Depuis la racine du dépôt au SHA testé, avec les dépendances locales, Python 3.12 et Node 24, exécuter ce bloc. Le répertoire temporaire est supprimé à la fin du test.

```bash
git diff --check 3478c5f07973c54f628f96364666063b45dbf866 a0eb39d060ee64832ee702b6e4a7fadd9c094918
git diff -U0 3478c5f07973c54f628f96364666063b45dbf866 a0eb39d060ee64832ee702b6e4a7fadd9c094918
python3 - <<'PYTHON'
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess
with TemporaryDirectory(dir='.',prefix='qa-terminal-') as folder:
    tmp=Path(folder)
    config=tmp/'vitest.config.mjs'
    config.write_text('''export default {
      esbuild: { jsx: 'automatic' },
      resolve: { alias: { '@vibecore/editor': process.cwd()+'/packages/editor/src/index.ts' } },
      test: { include: ['qa-terminal-*/terminal.check.spec.tsx','app/components/chat/useEditorCompositionHandoff.focus.spec.tsx'] }
    }'''.replace('qa-terminal-*',tmp.name))
    s=Path('app/components/chat/BaseChat.tsx').read_text()
    def button(marker):
     i=s.index(marker)
     return s[s.rindex('<button',0,i):s.index('</button>',i)+9]
    a=s.index('onClose={(event)',s.index('onActiveChange={setBottomTerminalView}'))+9
    b=s.index('}}',a)+1
    label=Path('app/lib/mobile-ide-tabs.ts').read_text().split('export const SHELL_TERMINAL_LABEL = ')[1].split(';')[0]
    (tmp/'terminal.check.spec.tsx').write_text('''/** @vitest-environment jsdom */
    import {useRef,useState} from 'react'
    import {render,cleanup,fireEvent} from '@testing-library/react'
    import {it,expect,afterEach} from 'vitest'
    import {chatEn,chatFr} from '../app/lib/i18n/catalogs/chat'
    afterEach(cleanup)
    function Fixture({dict}){
     const SHELL_TERMINAL_LABEL='''+label+'''
     const t=(key,args)=>dict[key].replace('{value0}',args?.value0)
     const terminalToggleRef=useRef(null), projectId="fixture", bottomTerminalView="terminal", useMobileIde=false
     const [terminalBottomOpen,setTerminalBottomOpen]=useState(false)
     const openBottomTerminal=()=>setTerminalBottomOpen(true)
     const onClose='''+s[a:b]+'''
     return <>'''+button('ref={terminalToggleRef}')+'''
     {terminalBottomOpen && <section aria-label={t('chat.copy.pinnedTerminal_c8fe22f6')}><pre>EXAMPLE 123</pre>'''+button('chat.copy.closeTerminalPanel_9f78d80c')+'''</section>}</>
    }
    for(const [lang,dict] of Object.entries({fr:chatFr,en:chatEn})){
     for(const detail of [0,1]) it(lang+' detail '+detail,()=>{
     const v=render(<Fixture dict={dict}/>)
     const toggle=v.getByRole('button')
     expect(toggle.title).toBe(toggle.getAttribute('aria-label'))
     toggle.focus()
     fireEvent.click(toggle,{detail})
     const close=v.getByRole('button',{name:lang==='fr'?'Fermer le panneau Terminal':'Close terminal panel'})
     expect(v.getByRole('region',{name:lang==='fr'?'Terminal épinglé':'Pinned terminal'})).toBeTruthy()
     expect(toggle.title.replaceAll(' ',' ')).toBe((lang==='fr'?'Basculer':'Toggle')+' Shell (Terminal)')
     console.log(lang,toggle.title,v.getByRole('region').getAttribute('aria-label'),close.getAttribute('aria-label'))
     close.focus()
     fireEvent.click(close,{detail})
     expect(v.queryByRole('region')).toBeNull()
     expect(document.activeElement===toggle).toBe(detail===0)
     fireEvent.click(toggle,{detail})
     expect(v.getByText('EXAMPLE 123')).toBeTruthy()
     fireEvent.click(toggle,{detail})
     expect(v.queryByRole('region')).toBeNull()
     })
    }
    ''')
    subprocess.run(['node_modules/.bin/vitest','run','--config',str(config)],check=True)
PYTHON
```
