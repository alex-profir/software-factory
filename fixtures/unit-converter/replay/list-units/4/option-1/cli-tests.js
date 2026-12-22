
test('--list prints the units grouped by system, each from the smallest', () => {
  assert.equal(run('--list').stdout, 'mm\ncm\nm\nkm\nin\nft\nyd\nmi\n');
});
