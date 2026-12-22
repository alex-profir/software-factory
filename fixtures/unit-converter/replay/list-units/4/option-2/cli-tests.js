
test('--list prints the units in alphabetical order', () => {
  assert.equal(run('--list').stdout, 'cm\nft\nin\nkm\nm\nmi\nmm\nyd\n');
});
