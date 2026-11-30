import { describe, it, expect } from 'vitest';
import {
  defaultState, validateState, isTypeAllowed, tabDef,
  PanelInstance, DashboardState, Placement, GRID,
  parsePlacement, computeMaximize, toggleFullGrid, validateTodoPanel,
} from './layout';

function serialize(state: DashboardState): unknown {
  return JSON.parse(JSON.stringify({ instances: state.instances, locked: state.locked }));
}

function globalNote(id: string, contentId?: string): PanelInstance {
  return {
    id,
    contentId,
    type: 'notes',
    placement: { x: 0, y: 0, w: 6, h: 6, visible: true, z: 1 },
    mode: 'linked',
    isGlobal: true,
    name: 'A note',
  };
}

describe('tab definitions', () => {
  it('allows each tab only its own panel types', () => {
    expect(isTypeAllowed('agent-smith', 'terminal')).toBe(true);
    expect(isTypeAllowed('agent-smith', 'api-picker')).toBe(false);
    expect(isTypeAllowed('rest-room', 'api-picker')).toBe(true);
    expect(isTypeAllowed('rest-room', 'terminal')).toBe(false);
  });

  it('supports notes in both tabs', () => {
    expect(isTypeAllowed('agent-smith', 'notes')).toBe(true);
    expect(isTypeAllowed('rest-room', 'notes')).toBe(true);
  });
});

describe('defaultState', () => {
  it('boots rest-room with its three singletons and no sessions panel', () => {
    const state = defaultState('rest-room');
    expect(state.instances.map((i) => i.type).sort()).toEqual(
      ['api-picker', 'rest-crafter', 'rest-response']
    );
    expect(state.instances.some((i) => i.type === 'sessions')).toBe(false);
  });

  it('boots agent-smith with its own default layout', () => {
    const state = defaultState('agent-smith');
    expect(state.instances.map((i) => i.type)).toEqual(
      ['sessions', 'terminal', 'shell', 'jira']
    );
  });

  it('returns an independent copy each call', () => {
    const a = defaultState('rest-room');
    a.instances[0].placement.x = 99;
    expect(defaultState('rest-room').instances[0].placement.x).toBe(0);
    expect(tabDef('rest-room').defaultInstances[0].placement.x).toBe(0);
  });
});

describe('validateState', () => {
  it('accepts a rest-room layout that has no sessions panel', () => {
    const parsed = validateState(serialize(defaultState('rest-room')), 'rest-room');
    expect(parsed).not.toBeNull();
    expect(parsed!.instances).toHaveLength(3);
  });

  it('drops panel types the target tab does not allow', () => {
    const raw = serialize(defaultState('agent-smith')) as { instances: PanelInstance[] };
    const parsed = validateState(raw, 'rest-room');
    expect(parsed).not.toBeNull();
    // Every agent-smith type is disallowed in rest-room, so all are dropped and
    // the three rest-room singletons are repaired back in.
    expect(parsed!.instances.map((i) => i.type).sort()).toEqual(
      ['api-picker', 'rest-crafter', 'rest-response']
    );
  });

  it('re-inserts a missing singleton instead of discarding the whole layout', () => {
    const raw = serialize(defaultState('rest-room')) as { instances: PanelInstance[] };
    raw.instances = raw.instances.filter((i) => i.type !== 'rest-response');
    const parsed = validateState(raw, 'rest-room');
    expect(parsed).not.toBeNull();
    expect(parsed!.instances.some((i) => i.type === 'rest-response')).toBe(true);
  });

  it('backfills contentId from id for legacy global notes panels', () => {
    const legacy = globalNote('notes-abc123');
    delete (legacy as { contentId?: string }).contentId;
    const parsed = validateState(
      { instances: [legacy], locked: false },
      'agent-smith'
    );
    expect(parsed!.instances.find((i) => i.type === 'notes')!.contentId).toBe('notes-abc123');
  });

  it('does not invent a contentId for non-notes panels', () => {
    const parsed = validateState(serialize(defaultState('agent-smith')), 'agent-smith');
    expect(parsed!.instances.every((i) => i.contentId === undefined)).toBe(true);
  });

  it('preserves the contentId of two views of the same note across a round-trip', () => {
    // Regression guard: overwriting contentId with the instance id here would
    // silently desync the two views — mirroring stops and one loads empty.
    const state: DashboardState = {
      instances: [globalNote('notes-viewA', 'note-row-1'), globalNote('notes-viewB', 'note-row-1')],
      locked: false,
    };
    const parsed = validateState(serialize(state), 'agent-smith');
    const notes = parsed!.instances.filter((i) => i.type === 'notes');
    expect(notes.map((i) => i.contentId)).toEqual(['note-row-1', 'note-row-1']);
    expect(notes.map((i) => i.id)).toEqual(['notes-viewA', 'notes-viewB']);
  });

  it('demotes a global panel persisted as the default', () => {
    // Regression guard: destroyPanel's default promotion used to pick a global
    // panel when the real default of that type was closed, badging a panel that
    // ignores the active session as its default view.
    const stale = { ...globalNote('notes-global', 'note-row-1'), mode: 'default' as const };
    const parsed = validateState(serialize({ instances: [stale], locked: false }), 'agent-smith');
    const note = parsed!.instances.find((i) => i.id === 'notes-global');
    expect(note!.mode).toBe('linked');
    expect(note!.isGlobal).toBe(true);
  });

  it('leaves a non-global default alone', () => {
    const parsed = validateState(serialize(defaultState('agent-smith')), 'agent-smith');
    const defaults = parsed!.instances.filter((i) => i.mode === 'default');
    expect(defaults.length).toBeGreaterThan(0);
    expect(defaults.every((i) => i.isGlobal === undefined)).toBe(true);
  });

  it('rejects a payload that is not the instances schema', () => {
    expect(validateState(null, 'agent-smith')).toBeNull();
    expect(validateState({ layout: {} }, 'agent-smith')).toBeNull();
  });
});

function panel(id: string, placement: Partial<Placement>, extra: Partial<PanelInstance> = {}): PanelInstance {
  return {
    id,
    type: 'terminal',
    placement: { x: 0, y: 0, w: 6, h: 6, visible: true, z: 1, ...placement },
    mode: 'linked',
    ...extra,
  };
}

describe('parsePlacement', () => {
  it('clamps a well-formed placement to the grid', () => {
    // When
    const parsed = parsePlacement({ x: 30, y: -2, w: 1, h: 40, visible: true, z: 3 });

    // Then
    expect(parsed).toEqual({ x: GRID - 2, y: 0, w: 2, h: GRID, visible: true, z: 3 });
  });

  it('rejects anything that is not a placement', () => {
    expect(parsePlacement(null)).toBeNull();
    expect(parsePlacement('x')).toBeNull();
    expect(parsePlacement({ x: 0, y: 0, w: 2, h: 3, visible: 'yes', z: 1 })).toBeNull();
  });
});

describe('computeMaximize', () => {
  it('grows a panel into adjacent empty space without remembering where it was', () => {
    // Given
    const instances = [panel('a', { x: 0, y: 0, w: 12, h: 24 })];

    // When
    const result = computeMaximize(instances, 'a');

    // Then
    expect(result).toEqual({ placement: { x: 0, y: 0, w: GRID, h: GRID, visible: true, z: 1 } });
  });

  it('overlays the whole grid when there is no empty space, remembering the placement', () => {
    // Given
    const instances = [
      panel('a', { x: 0, y: 0, w: 12, h: 24, z: 1 }),
      panel('b', { x: 12, y: 0, w: 12, h: 24, z: 2 }),
    ];

    // When
    const result = computeMaximize(instances, 'a');

    // Then
    expect(result).toEqual({
      placement: { x: 0, y: 0, w: GRID, h: GRID, visible: true, z: 3 },
      preMaximizePlacement: instances[0].placement,
    });
  });

  it('restores a maximized panel to its previous placement when it is still free', () => {
    // Given
    const previous: Placement = { x: 0, y: 0, w: 12, h: 24, visible: true, z: 1 };
    const instances = [
      panel('a', { x: 0, y: 0, w: GRID, h: GRID, z: 3 }, { preMaximizePlacement: previous }),
      panel('b', { x: 12, y: 0, w: 12, h: 24, z: 2 }),
    ];

    // When
    const result = computeMaximize(instances, 'a');

    // Then
    expect(result).toEqual({ placement: previous });
  });

  it('falls back to a spawn placement when the previous placement is taken', () => {
    // Given
    const previous: Placement = { x: 0, y: 0, w: 12, h: 24, visible: true, z: 1 };
    const instances = [
      panel('a', { x: 0, y: 0, w: GRID, h: GRID, z: 3 }, { preMaximizePlacement: previous }),
      panel('b', { x: 0, y: 0, w: 12, h: 12, z: 2 }),
    ];

    // When
    const result = computeMaximize(instances, 'a');

    // Then
    expect(result?.placement).toMatchObject({ x: 12, y: 0, w: 12, h: 24 });
    expect(result?.preMaximizePlacement).toBeUndefined();
  });

  it('ignores a hidden or unknown panel', () => {
    expect(computeMaximize([panel('a', { visible: false })], 'a')).toBeNull();
    expect(computeMaximize([], 'a')).toBeNull();
  });
});

describe('toggleFullGrid', () => {
  it('maximizes to the whole grid and back again', () => {
    // Given
    const start: Placement = { x: 3, y: 2, w: 18, h: 20, visible: true, z: 1 };

    // When
    const maximized = toggleFullGrid(start);
    const restored = toggleFullGrid(maximized.placement, maximized.preMaximizePlacement);

    // Then
    expect(maximized).toEqual({ placement: { ...start, x: 0, y: 0, w: GRID, h: GRID }, preMaximizePlacement: start });
    expect(restored).toEqual({ placement: start });
  });

  it('maximizes a full-size panel that has nothing to restore to', () => {
    // Given
    const full: Placement = { x: 0, y: 0, w: GRID, h: GRID, visible: true, z: 1 };

    // When
    const result = toggleFullGrid(full);

    // Then
    expect(result).toEqual({ placement: full, preMaximizePlacement: full });
  });
});

describe('validateTodoPanel', () => {
  it('reads the stored geometry', () => {
    // Given
    const stored = {
      placement: { x: 1, y: 1, w: 10, h: 10, visible: false, z: 4 },
      preMaximizePlacement: { x: 2, y: 2, w: 4, h: 4, visible: true, z: 1 },
    };

    // When
    const geometry = validateTodoPanel(stored);

    // Then
    expect(geometry).toEqual({
      placement: { x: 1, y: 1, w: 10, h: 10, visible: true, z: 4 },
      preMaximizePlacement: stored.preMaximizePlacement,
    });
  });

  it('drops a malformed pre-maximize placement but keeps the rest', () => {
    expect(validateTodoPanel({
      placement: { x: 1, y: 1, w: 10, h: 10, visible: true, z: 1 },
      preMaximizePlacement: 'nope',
    })?.preMaximizePlacement).toBeUndefined();
  });

  it('rejects a payload without a valid placement', () => {
    expect(validateTodoPanel(null)).toBeNull();
    expect(validateTodoPanel({})).toBeNull();
    expect(validateTodoPanel({ placement: { x: 1 } })).toBeNull();
  });
});
