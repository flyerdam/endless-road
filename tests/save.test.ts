import { describe, expect, it } from 'vitest';
import { GENERATOR_VERSION } from '../src/core/version';
import { defaultSave, forgetWorld, isCurrentDiscovery, migrateSave, savedWorlds } from '../src/save';

describe('lista światów w zapisie', () => {
  it('pokazuje każdy świat z postępem, najdłużej jeżdżony pierwszy', () => {
    const data = {
      ...defaultSave(),
      discoveries: { mazury: [{ id: 't', name: 'A', kind: 'wieś', x: 0, z: 0, km: 0, at: 0 }], beskidy: [], pusty: [] },
      distance: { mazury: 2500, kaszuby: 9000, beskidy: 200 },
    };
    const worlds = savedWorlds(data);
    expect(worlds.map((w) => w.seed)).toEqual(['kaszuby', 'mazury', 'beskidy']);
    expect(worlds[0]).toMatchObject({ seed: 'kaszuby', km: 9, discoveries: 0 });
    expect(worlds[1]).toMatchObject({ seed: 'mazury', km: 2.5, discoveries: 1 });
    expect(worlds.every((w) => w.bytes > 0)).toBe(true);
  });

  it('zapomnienie świata usuwa tylko jego wpisy', () => {
    const data = { ...defaultSave(), discoveries: { mazury: [], beskidy: [] }, distance: { mazury: 100, beskidy: 200 } };
    forgetWorld(data, 'mazury');
    expect(savedWorlds(data).map((w) => w.seed)).toEqual(['beskidy']);
    forgetWorld(data, 'nieznany');
    expect(savedWorlds(data)).toHaveLength(1);
  });
});

describe('zapis gry', () => {
  it('brak lub uszkodzony zapis daje stan domyślny', () => {
    expect(migrateSave(null)).toEqual({ data: defaultSave(), worldChanged: false });
    expect(migrateSave('{nie json').data).toEqual(defaultSave());
    expect(migrateSave('null').data).toEqual(defaultSave());
    expect(migrateSave(JSON.stringify({ version: 99 })).data).toEqual(defaultSave());
  });

  it('zapis z bieżącej wersji wraca bez zmian', () => {
    const data = { ...defaultSave(), seed: 'mazury', x: 120, z: -40, yaw: 1 };
    const { data: back, worldChanged } = migrateSave(JSON.stringify(data));
    expect(worldChanged).toBe(false);
    expect(back).toMatchObject({ seed: 'mazury', x: 120, z: -40, yaw: 1 });
  });

  it('zapis ze starszego generatora zachowuje pozycję, seed i dziennik', () => {
    const old = {
      ...defaultSave(),
      generator: GENERATOR_VERSION - 1,
      seed: 'mazury',
      x: 5000,
      z: 300,
      discoveries: { mazury: [{ id: 't1', name: 'Kępice', kind: 'miasteczko', x: 0, z: 0, km: 1, at: 0 }] },
    };
    const { data, worldChanged } = migrateSave(JSON.stringify(old));
    expect(worldChanged).toBe(true);
    expect(data.generator).toBe(GENERATOR_VERSION);
    expect(data).toMatchObject({ seed: 'mazury', x: 5000, z: 300 });
    expect(data.discoveries['mazury']).toHaveLength(1);
  });

  it('wpisy dziennika bez wersji należą do generatora 1', () => {
    const d = { id: 't', name: 'A', kind: 'wieś', x: 0, z: 0, km: 0, at: 0 };
    expect(isCurrentDiscovery(d)).toBe((GENERATOR_VERSION as number) === 1);
    expect(isCurrentDiscovery({ ...d, generator: GENERATOR_VERSION })).toBe(true);
    expect(isCurrentDiscovery({ ...d, generator: GENERATOR_VERSION + 1 })).toBe(false);
  });

  it('pozycja null z JSON nie udaje liczby', () => {
    const { data } = migrateSave(JSON.stringify({ ...defaultSave(), x: null, z: null }));
    expect(Number.isNaN(data.x)).toBe(true);
  });
});
