
test('a temperature has at most one decimal', () => {
  assert.equal(run('100', 'f', 'c').stdout, '37.8\n');
});
