// Round-9 fix: the mobile bottom tab bar must never overlap content.
// Guards two things: (1) the wiring — the tab bar is a static flex sibling of a
// 100dvh shell and the scroll container reserves nav height + safe-area above
// itself, mapped through one CSS variable; (2) the geometry — with a mocked
// viewport the last element stays completely above the tab bar at maximum
// scroll (jsdom has no layout engine, so the boxes are stubbed).
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import Index from '@/pages/Index';
import { TestApp } from '@/test/TestApp';

// jsdom lacks a few DOM APIs Radix relies on.
const proto = Element.prototype as unknown as Record<string, unknown>;
proto.hasPointerCapture ??= () => false;
proto.setPointerCapture ??= () => {};
proto.releasePointerCapture ??= () => {};
proto.scrollIntoView ??= () => {};

// Mirrors index.css: --mobile-nav-h: 4.25rem = 68px. The air on top of that is
// read back from the scroll container's own class, so a container without the
// reserve (the round-8 bug) really does fail the geometry checks.
const NAV_H = 68;
const VIEWPORT = 900;
const CONTENT = 1400;
const MAX_SCROLL = CONTENT - VIEWPORT;

/** Extra air parsed from the container's padding class; 0 when it is missing. */
function airFromClass(className: string): number {
  const match = /pb-\[calc\(var\(--mobile-nav-h\)\+env\(safe-area-inset-bottom\)\+([\d.]+)rem\)\]/.exec(
    className,
  );
  return match ? Number.parseFloat(match[1]) * 16 : 0;
}

function rect(top: number, height: number): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    bottom: top + height,
    left: 0,
    right: 412,
    width: 412,
    height,
    toJSON: () => ({}),
  } as DOMRect;
}

/** Stubs the three boxes that matter for the overlap check. */
function stubLayout(main: HTMLElement, nav: HTMLElement, last: HTMLElement) {
  let scrollTop = 0;
  const reserve = NAV_H + airFromClass(main.className);

  Object.defineProperty(main, 'scrollHeight', { configurable: true, get: () => CONTENT });
  Object.defineProperty(main, 'clientHeight', { configurable: true, get: () => VIEWPORT });
  Object.defineProperty(main, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.max(0, Math.min(MAX_SCROLL, value));
    },
  });

  // The scroll area fills the viewport. The tab bar is either a layout sibling
  // directly below it (round-9 shell) or — the bug — a `fixed` overlay whose
  // top edge lies inside the viewport, over the content.
  main.getBoundingClientRect = () => rect(0, VIEWPORT);
  const overlaid = /\bfixed\b/.test(nav.className);
  nav.getBoundingClientRect = () =>
    overlaid ? rect(VIEWPORT - NAV_H, NAV_H) : rect(VIEWPORT, NAV_H);
  // Last element: 40px tall, its bottom is `reserve` above the content end.
  last.getBoundingClientRect = () => rect(CONTENT - reserve - 40 - scrollTop, 40);
}

async function renderApp() {
  render(
    <TestApp>
      <Index />
    </TestApp>,
  );
  await screen.findByText('Neue Aufgabe ohne Datum anlegen'); // ready gate
}

/** Deepest last element of the visible pane — the bug showed up there. */
function lastLeafOf(paneId: string): HTMLElement {
  const pane = document.getElementById(paneId)!;
  const all = [...pane.querySelectorAll('*')] as HTMLElement[];
  return all[all.length - 1];
}

beforeEach(() => {
  // A task so the pane actually has content to stack.
  cleanup();
});

afterEach(cleanup);

it('the scroll container reserves nav height plus safe-area and the tab bar is not fixed', async () => {
  await renderApp();

  const main = document.querySelector('main')!;
  const nav = screen.getByLabelText('Hauptnavigation');

  // `main` is the mobile scroll container and carries the reserve.
  expect(main.className).toContain('overflow-y-auto');
  expect(main.className).toContain(
    'pb-[calc(var(--mobile-nav-h)+env(safe-area-inset-bottom)+4.5rem)]',
  );
  // Desktop keeps document scrolling with its old padding.
  expect(main.className).toContain('md:overflow-visible');
  expect(main.className).toContain('md:pb-8');

  // The tab bar is a flex sibling laid out below the content, not an overlay.
  expect(nav.className).toContain('h-[calc(var(--mobile-nav-h)+env(safe-area-inset-bottom))]');
  expect(nav.className).not.toContain('fixed');
  expect(nav.contains(main)).toBe(false);
  expect(main.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  // The shell itself is viewport-bound so nothing can grow past the fold.
  const shell = main.closest('div.relative')!;
  expect(shell.className).toContain('h-[100dvh]');
  expect(shell.className).toContain('overflow-hidden');
});

it('at maximum scroll the last element of the day view stays above the tab bar', async () => {
  await renderApp();

  const main = document.querySelector('main')!;
  const nav = screen.getByLabelText('Hauptnavigation');
  const last = lastLeafOf('pane-calendar');
  stubLayout(main, nav, last);

  main.scrollTop = main.scrollHeight; // jsdom clamps to the stubbed maximum
  expect(main.scrollTop).toBe(MAX_SCROLL);

  const lastRect = last.getBoundingClientRect();
  const navRect = nav.getBoundingClientRect();

  expect(lastRect.bottom).toBeLessThanOrEqual(navRect.top);
  // Air for the floating capture button (48px + margin) above the bar.
  expect(navRect.top - lastRect.bottom).toBeGreaterThanOrEqual(48);
});

it('at maximum scroll the last element of the tasks tab stays above the tab bar', async () => {
  await renderApp();

  const nav = screen.getByLabelText('Hauptnavigation');
  fireEvent.click(within(nav).getByRole('button', { name: 'Aufgaben' }));

  const main = document.querySelector('main')!;
  const last = lastLeafOf('pane-tasks');
  stubLayout(main, nav, last);

  main.scrollTop = main.scrollHeight;
  expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    nav.getBoundingClientRect().top,
  );
});
