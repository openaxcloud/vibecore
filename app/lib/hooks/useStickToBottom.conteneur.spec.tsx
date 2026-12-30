/** @vitest-environment jsdom */

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useStickToBottom } from './useStickToBottom';

/**
 * BUG-WEBKIT-SCROLL-FIL-001 — l'ordre de mise en page que WebKit produit et
 * que Chromium ne produit pas, rejoué dans jsdom.
 *
 * Mesuré sur le canari WebKit iPhone (run 1945 sur `main`, mobile 390, deux
 * essais de suite) : `scrollTop=0 scrollHeight=2563 clientHeight=599` et aucune
 * pilule — le hook se croyait en bas. Le premier redimensionnement du CONTENU
 * arrive alors que le conteneur n'est pas encore contraint (clientHeight =
 * scrollHeight) : la cible de défilement vaut 0, le collage « instantané » se
 * termine aussitôt, puis le conteneur se contracte et plus rien ne rejoue le
 * collage. Ce test reproduit exactement cette séquence ; sans l'observation du
 * conteneur il reste rouge (scrollTop = 0).
 *
 * jsdom n'a pas de mise en page : les dimensions sont posées à la main, avec un
 * `scrollTop` borné comme le fait un navigateur (jamais au-delà de
 * scrollHeight − clientHeight) — c'est précisément cette borne qui perd
 * l'écriture quand le conteneur n'est pas encore défilant.
 */

type Rappel = (entries: Array<{ contentRect: { height: number } }>) => void;

const observations = new Map<Element, Rappel>();

class ResizeObserverFactice {
  private readonly _rappel: Rappel;

  constructor(rappel: Rappel) {
    this._rappel = rappel;
  }

  observe(element: Element) {
    observations.set(element, this._rappel);
  }

  unobserve(element: Element) {
    observations.delete(element);
  }

  disconnect() {
    for (const [element, rappel] of observations) {
      if (rappel === this._rappel) {
        observations.delete(element);
      }
    }
  }
}

function poserLesDimensions(element: HTMLElement, dims: { scrollHeight: number; clientHeight: number }) {
  let scrollTop = 0;

  const etat = { ...dims };

  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => etat.scrollHeight });
  Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => etat.clientHeight });
  Object.defineProperty(element, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (valeur: number) => {
      // La borne du navigateur : on ne défile jamais au-delà du contenu.
      scrollTop = Math.max(0, Math.min(valeur, etat.scrollHeight - etat.clientHeight));
    },
  });

  return etat;
}

function Fil({ hookRef }: { hookRef?: { current?: ReturnType<typeof useStickToBottom> } }) {
  const hook = useStickToBottom({ initial: 'instant', resize: 'instant' });
  const { scrollRef, contentRef, isAtBottom } = hook;

  if (hookRef) {
    hookRef.current = hook;
  }

  return (
    <div ref={scrollRef} data-testid="conteneur" style={{ overflow: 'auto' }}>
      <div ref={contentRef} data-testid="contenu" />
      {!isAtBottom && <button data-testid="retour-en-bas">Dernier message</button>}
    </div>
  );
}

async function laisserLesImagesPasser(nombre = 6) {
  for (let i = 0; i < nombre; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
}

describe('useStickToBottom — le conteneur contraint APRÈS le premier calcul (ordre WebKit)', () => {
  beforeEach(() => {
    observations.clear();
    vi.stubGlobal('ResizeObserver', ResizeObserverFactice);

    if (typeof globalThis.requestAnimationFrame !== 'function') {
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 8));
    }
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each(['layout', 'touchstart', 'keydown', 'pointerdown', 'navigation'])(
    'WebKit initial resize before the first scroll event (%s)',
    async (source) => {
      const { getByTestId, queryByTestId } = render(<Fil />);
      const container = getByTestId('conteneur');
      const content = getByTestId('contenu');
      const dims = poserLesDimensions(container, { scrollHeight: 962, clientHeight: 589 });

      await act(async () => {
        observations.get(content)!([{ contentRect: { height: 962 } }]);
        expect(container.scrollTop).toBe(372);

        // Recorded on WebKit 390. Reflow precedes the scroll event for the initial write.
        if (source !== 'navigation') {
          dims.scrollHeight = 930;
        }

        if (source !== 'layout' && source !== 'navigation') {
          container.dispatchEvent(new Event(source, { bubbles: true }));
        }

        container.scrollTop = 248;
        container.dispatchEvent(new Event('scroll'));
        observations.get(content)!([{ contentRect: { height: dims.scrollHeight } }]);
      });

      const reading = source !== 'layout';
      expect(Boolean(queryByTestId('retour-en-bas'))).toBe(reading);
      await laisserLesImagesPasser();
      expect(container.scrollTop).toBe(reading ? 248 : 340);

      // A subsequent stream must respect the reader's position.
      dims.scrollHeight = 1200;
      await act(async () => observations.get(content)!([{ contentRect: { height: 1200 } }]));
      expect(container.scrollTop).toBe(reading ? 248 : 610);
      expect(Boolean(queryByTestId('retour-en-bas'))).toBe(reading);
    },
  );

  it('conserve le point de lecture pendant un aller-retour Agent → Aperçu → Agent', async () => {
    const { getByTestId } = render(<Fil />);
    const conteneur = getByTestId('conteneur');
    const contenu = getByTestId('contenu');
    const dims = poserLesDimensions(conteneur, { scrollHeight: 2434, clientHeight: 636 });

    const mesurer = async (hauteur: number, visible: number) => {
      dims.scrollHeight = hauteur;
      dims.clientHeight = visible;

      await act(async () => {
        observations.get(contenu)!([{ contentRect: { height: hauteur } }]);
        observations.get(conteneur)!([{ contentRect: { height: visible } }]);
      });
      await laisserLesImagesPasser();
    };

    // En bas du fil, les nouveaux messages doivent toujours être suivis.
    await mesurer(2200, 636);
    await mesurer(0, 0);
    await mesurer(2434, 636);
    expect(conteneur.scrollTop).toBeGreaterThanOrEqual(2434 - 636 - 1);

    await act(async () => {
      conteneur.scrollTop = 650;
      conteneur.dispatchEvent(new Event('scroll'));
    });
    await laisserLesImagesPasser();
    expect(getByTestId('retour-en-bas')).toBeTruthy();

    // display: none pendant la consultation de l'aperçu, puis retour au fil.
    await mesurer(0, 0);
    await mesurer(2434, 636);
    expect(conteneur.scrollTop).toBe(650);
    expect(getByTestId('retour-en-bas')).toBeTruthy();
  });

  it('recolle en bas quand le conteneur se contracte alors que le fil est censé y être', async () => {
    const { getByTestId } = render(<Fil />);
    const conteneur = getByTestId('conteneur');
    const contenu = getByTestId('contenu');

    // Séquence WebKit : le contenu mesure 2 563 px, le conteneur n'est PAS encore contraint.
    const dims = poserLesDimensions(conteneur, { scrollHeight: 2563, clientHeight: 2563 });
    expect(observations.has(contenu), 'le contenu doit être observé').toBe(true);
    expect(observations.has(conteneur), 'le conteneur doit être observé').toBe(true);

    await act(async () => {
      observations.get(contenu)!([{ contentRect: { height: 2563 } }]);
    });
    await laisserLesImagesPasser();

    // Rien à défiler : la cible vaut 0. C'est l'état où le hook « se croit en bas ».
    expect(conteneur.scrollTop).toBe(0);

    // La mise en page contraint enfin le conteneur à 599 px de haut.
    dims.clientHeight = 599;

    await act(async () => {
      observations.get(conteneur)!([{ contentRect: { height: 599 } }]);
    });
    await laisserLesImagesPasser();

    // Cible du hook : scrollHeight − 1 − clientHeight.
    expect(conteneur.scrollTop).toBeGreaterThanOrEqual(2563 - 1 - 599);
  });

  it('ne ramène JAMAIS de force un utilisateur qui a remonté le fil', async () => {
    const { getByTestId } = render(<Fil />);
    const conteneur = getByTestId('conteneur');
    const contenu = getByTestId('contenu');
    const dims = poserLesDimensions(conteneur, { scrollHeight: 2563, clientHeight: 599 });

    await act(async () => {
      observations.get(contenu)!([{ contentRect: { height: 2563 } }]);
    });
    await laisserLesImagesPasser();
    expect(conteneur.scrollTop).toBeGreaterThanOrEqual(2563 - 1 - 599);

    // L'utilisateur remonte à la molette : le hook s'échappe du collage.
    await act(async () => {
      conteneur.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
    });
    conteneur.scrollTop = 400;
    await act(async () => {
      conteneur.dispatchEvent(new Event('scroll'));
    });
    await laisserLesImagesPasser();

    // Le conteneur change de hauteur (clavier, barre d'adresse…) : on ne le ramène pas.
    dims.clientHeight = 420;

    await act(async () => {
      observations.get(conteneur)!([{ contentRect: { height: 420 } }]);
    });
    await laisserLesImagesPasser();

    expect(conteneur.scrollTop).toBe(400);
  });

  /*
   * ANCRAGE DANS LA MÊME IMAGE — mesuré le 2026-09-28 sur de vrais tours en
   * production à 390 px : la notice « Erreur d'aperçu » réduisait le fil de 75
   * à 102 px et le recollage arrivait 20 à 80 ms plus tard ; l'image
   * intermédiaire montrait le bas du fil masqué. Les assertions ci-dessous sont
   * lues SANS laisser passer une seule image après le rappel.
   */
  it('le conteneur rétrécit : recollé DANS le rappel, avant toute image', async () => {
    const { getByTestId } = render(<Fil />);
    const conteneur = getByTestId('conteneur');
    const contenu = getByTestId('contenu');
    const dims = poserLesDimensions(conteneur, { scrollHeight: 2563, clientHeight: 599 });

    await act(async () => {
      observations.get(contenu)!([{ contentRect: { height: 2563 } }]);
    });
    await laisserLesImagesPasser();
    expect(conteneur.scrollTop).toBeGreaterThanOrEqual(2563 - 1 - 599);

    // La notice apparaît sous le fil : 102 px de moins.
    dims.clientHeight = 497;
    observations.get(conteneur)!([{ contentRect: { height: 497 } }]);

    expect(conteneur.scrollTop, 'aucune image ne doit être peinte avec le bas masqué').toBeGreaterThanOrEqual(
      2563 - 1 - 497,
    );
  });

  it('un bloc s’ajoute en bas : recollé DANS le rappel, avant toute image', async () => {
    const { getByTestId } = render(<Fil />);
    const conteneur = getByTestId('conteneur');
    const contenu = getByTestId('contenu');
    const dims = poserLesDimensions(conteneur, { scrollHeight: 2563, clientHeight: 599 });

    await act(async () => {
      observations.get(contenu)!([{ contentRect: { height: 2563 } }]);
    });
    await laisserLesImagesPasser();

    dims.scrollHeight = 2663;
    observations.get(contenu)!([{ contentRect: { height: 2663 } }]);

    expect(conteneur.scrollTop).toBeGreaterThanOrEqual(2663 - 1 - 599);
  });

  it('TÉMOIN — un utilisateur remonté n’est pas recollé, même dans le rappel', async () => {
    const { getByTestId } = render(<Fil />);
    const conteneur = getByTestId('conteneur');
    const contenu = getByTestId('contenu');
    const dims = poserLesDimensions(conteneur, { scrollHeight: 2563, clientHeight: 599 });

    await act(async () => {
      observations.get(contenu)!([{ contentRect: { height: 2563 } }]);
    });
    await laisserLesImagesPasser();

    await act(async () => {
      conteneur.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
    });
    conteneur.scrollTop = 400;
    await act(async () => {
      conteneur.dispatchEvent(new Event('scroll'));
    });
    await laisserLesImagesPasser();

    dims.scrollHeight = 2663;
    observations.get(contenu)!([{ contentRect: { height: 2663 } }]);

    expect(conteneur.scrollTop).toBe(400);
  });

  for (const changement of ['conteneur', 'contenu'] as const) {
    it(`préserve la remontée sans molette avant le rappel de redimensionnement du ${changement}`, async () => {
      const { getByTestId } = render(<Fil />);
      const conteneur = getByTestId('conteneur');
      const contenu = getByTestId('contenu');
      const dims = poserLesDimensions(conteneur, { scrollHeight: 2563, clientHeight: 599 });
      await act(async () => {
        observations.get(contenu)!([{ contentRect: { height: 2563 } }]);
      });
      await laisserLesImagesPasser();
      expect(conteneur.scrollTop).toBeGreaterThanOrEqual(1963);

      /*
       * Tactile/clavier : pas de WheelEvent pour annoncer l'intention.
       * Le ResizeObserver peut arriver avant le timeout de traitement du scroll.
       */
      await act(async () => {
        conteneur.scrollTop = 0;
        conteneur.dispatchEvent(new Event('scroll'));

        if (changement === 'conteneur') {
          dims.clientHeight = 420;
          observations.get(conteneur)!([{ contentRect: { height: 420 } }]);
        } else {
          dims.scrollHeight = 2663;
          observations.get(contenu)!([{ contentRect: { height: 2663 } }]);
        }
      });
      await laisserLesImagesPasser();
      expect(conteneur.scrollTop, 'le redimensionnement ne doit pas annuler la remontée').toBe(0);
      expect(getByTestId('retour-en-bas')).toBeTruthy();
    });
  }
  it.each([0, 24])('composer resize leaves the reader %i px from the new bottom', async (offset) => {
    const hookRef: { current?: ReturnType<typeof useStickToBottom> } = {};
    const { getByTestId, queryByTestId } = render(<Fil hookRef={hookRef} />);
    const container = getByTestId('conteneur');
    const content = getByTestId('contenu');
    const dims = poserLesDimensions(container, { scrollHeight: 1123, clientHeight: 547 });

    await act(async () => observations.get(content)!([{ contentRect: { height: 1123 } }]));
    await laisserLesImagesPasser();
    await act(async () => {
      container.dispatchEvent(new Event('scroll'));
    });
    await laisserLesImagesPasser();

    // The composer shrinks. Only the viewport grows, the transcript is unchanged.
    await act(async () => {
      dims.clientHeight = 584;
      container.scrollTop = 539;
      observations.get(container)!([{ contentRect: { height: 584 } }]);

      // A real upward scroll after layout must still cancel following, even within the pill tolerance.
      container.scrollTop -= offset;
      container.dispatchEvent(new Event('scroll'));
    });
    await laisserLesImagesPasser();
    expect(hookRef.current!.escapedFromLock).toBe(offset > 0);

    await act(async () => {
      dims.scrollHeight = 2197;
      observations.get(content)!([{ contentRect: { height: 2197 } }]);
    });
    await laisserLesImagesPasser();
    expect(Boolean(queryByTestId('retour-en-bas'))).toBe(offset > 0);
    expect(container.scrollTop).toBe(offset ? 539 - offset : 2197 - 584 - 1);
  });

  it('garde le collage après un clamp au nouveau bas puis une croissance', async () => {
    const { getByTestId, queryByTestId } = render(<Fil />);
    const conteneur = getByTestId('conteneur');
    const contenu = getByTestId('contenu');
    const dims = poserLesDimensions(conteneur, { scrollHeight: 2563, clientHeight: 599 });
    await act(async () => {
      observations.get(contenu)!([{ contentRect: { height: 2563 } }]);
    });
    await laisserLesImagesPasser();
    await act(async () => {
      dims.scrollHeight = 1563;
      conteneur.scrollTop = 964;
      conteneur.dispatchEvent(new Event('scroll'));
      observations.get(contenu)!([{ contentRect: { height: 1563 } }]);
    });
    await laisserLesImagesPasser();
    expect(queryByTestId('retour-en-bas')).toBeNull();
    await act(async () => {
      dims.scrollHeight = 2663;
      observations.get(contenu)!([{ contentRect: { height: 2663 } }]);
    });
    await laisserLesImagesPasser();
    expect(conteneur.scrollTop).toBeGreaterThanOrEqual(2063);
    expect(queryByTestId('retour-en-bas')).toBeNull();
  });
  it('respecte une animation explicitement non interruptible', async () => {
    const hookRef: { current?: ReturnType<typeof useStickToBottom> } = {};
    const { getByTestId, queryByTestId } = render(<Fil hookRef={hookRef} />);
    const conteneur = getByTestId('conteneur');
    const contenu = getByTestId('contenu');
    poserLesDimensions(conteneur, { scrollHeight: 2563, clientHeight: 599 });
    await act(async () => {
      observations.get(contenu)!([{ contentRect: { height: 2563 } }]);
    });
    await laisserLesImagesPasser();
    await act(async () => {
      hookRef.current!.scrollToBottom({ animation: 'instant', ignoreEscapes: true, duration: 1000 });
    });
    await laisserLesImagesPasser(2);
    expect(hookRef.current!.state.animation?.ignoreEscapes).toBe(true);
    await act(async () => {
      conteneur.scrollTop = 0;
      conteneur.dispatchEvent(new Event('scroll'));
    });
    await laisserLesImagesPasser(2);
    expect(hookRef.current!.escapedFromLock).toBe(false);
    expect(queryByTestId('retour-en-bas')).toBeNull();
    expect(conteneur.scrollTop).toBeGreaterThanOrEqual(1963);
    hookRef.current!.stopScroll();
  });
});
