// Todd-Coxeter coset enumeration over the trivial subgroup.
//
// Given a finite presentation <g_1..g_n | relators>, this builds the table
// "world x generator -> world" that the renderer and the player tracking use:
// every element of the group is one world, and crossing a face of the cut
// surface multiplies the current world by that face's generator (on the right).
//
// Words are arrays of non-zero integers: generator i (1-based) is +i and its
// inverse is -i. Table columns are 2*(i-1) for g_i and 2*(i-1)+1 for its
// inverse, so "column ^ 1" is the inverse column.
//
// A completed enumeration proves that the group is finite and gives its exact
// order. If the number of cosets exceeds maxCosets the function returns null:
// the group is infinite, or the cap is too small.

class Overflow extends Error {}

export function enumerateCosets(numGens, relators, maxCosets = 20000) {
  const ncols = 2 * numGens;
  const col = (x) => (x > 0 ? 2 * (x - 1) : 2 * (-x - 1) + 1);
  const rels = relators.filter((r) => r.length > 0).map((r) => r.map(col));

  const table = [new Int32Array(ncols).fill(-1)];
  const parent = [0];

  const find = (a) => {
    let r = a;
    while (parent[r] !== r) r = parent[r];
    while (parent[a] !== r) {
      const next = parent[a];
      parent[a] = r;
      a = next;
    }
    return r;
  };

  const define = (a, c) => {
    const b = table.length;
    if (b >= maxCosets) throw new Overflow();
    table.push(new Int32Array(ncols).fill(-1));
    parent.push(b);
    table[a][c] = b;
    table[b][c ^ 1] = a;
    return b;
  };

  const coincidence = (a0, b0) => {
    const queue = [[a0, b0]];
    while (queue.length) {
      let [a, b] = queue.pop();
      a = find(a);
      b = find(b);
      if (a === b) continue;
      if (a > b) [a, b] = [b, a];
      parent[b] = a; // b dies and is merged into a
      const rowb = table[b];
      for (let c = 0; c < ncols; c++) {
        let t = rowb[c];
        if (t === -1) continue;
        rowb[c] = -1;
        t = find(t);
        if (table[t][c ^ 1] === b) table[t][c ^ 1] = -1;
        const a2 = find(a);
        const u = table[a2][c];
        if (u === -1) {
          table[a2][c] = t;
          if (table[t][c ^ 1] === -1) table[t][c ^ 1] = a2;
          else queue.push([table[t][c ^ 1], a2]);
        } else {
          queue.push([u, t]);
          if (table[t][c ^ 1] === -1) table[t][c ^ 1] = a2;
        }
      }
    }
  };

  const scanAndFill = (a, rel) => {
    for (;;) {
      a = find(a);
      let f = a, i = 0;
      let b = a, j = rel.length - 1;
      while (i <= j && table[f][rel[i]] !== -1) {
        f = find(table[f][rel[i]]);
        i++;
      }
      if (i > j) {
        if (f !== b) coincidence(f, b);
        return;
      }
      while (j >= i && table[b][rel[j] ^ 1] !== -1) {
        b = find(table[b][rel[j] ^ 1]);
        j--;
      }
      if (j < i) {
        coincidence(f, b);
        return;
      }
      if (j === i) {
        table[f][rel[i]] = b;
        table[b][rel[i] ^ 1] = f;
        return;
      }
      define(f, rel[i]);
    }
  };

  try {
    for (let a = 0; a < table.length; a++) {
      if (find(a) !== a) continue;
      for (const rel of rels) {
        if (find(a) !== a) break;
        scanAndFill(a, rel);
      }
      if (find(a) !== a) continue;
      for (let c = 0; c < ncols; c++) {
        if (table[a][c] === -1) define(a, c);
      }
    }
  } catch (e) {
    if (e instanceof Overflow) return null;
    throw e;
  }

  // Renumber the surviving cosets breadth-first from the identity, so that
  // worlds close to the starting world get small numbers.
  const newId = new Map([[find(0), 0]]);
  const order = [find(0)];
  for (let k = 0; k < order.length; k++) {
    const row = table[order[k]];
    for (let c = 0; c < ncols; c++) {
      const t = find(row[c]);
      if (!newId.has(t)) {
        newId.set(t, order.length);
        order.push(t);
      }
    }
  }
  const numWorlds = order.length;
  const out = new Int32Array(numWorlds * ncols);
  for (let k = 0; k < numWorlds; k++) {
    const row = table[order[k]];
    for (let c = 0; c < ncols; c++) out[k * ncols + c] = newId.get(find(row[c]));
  }
  // Consistency: every column is a permutation and inverse columns undo it.
  for (let k = 0; k < numWorlds; k++) {
    for (let c = 0; c < ncols; c++) {
      const t = out[k * ncols + c];
      if (out[t * ncols + (c ^ 1)] !== k) throw new Error('coset table is inconsistent');
    }
  }
  return { numWorlds, ncols, table: out };
}
