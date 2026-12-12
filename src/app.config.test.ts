import appJson from '../app.json';

describe('app.json', () => {
  it('has the app name and Android package', () => {
    expect(appJson.expo.name).toBe('Účtenkář');
    expect(appJson.expo.android.package).toBe('io.github.jantydlacka.uctenkar');
  });
});
