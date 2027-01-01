// Optional instrumentation of the existing fixture only. Leave the product untouched.
export default {
  resolve: { alias: { '~': process.cwd() + '/app' } },
  test: { environment: 'node', watch: false },
  plugins: process.env.DELAY_READBACK === '1' ? [{
    name: 'delay-mocked-readback',
    enforce: 'pre',
    transform(code, id) {
      if (!id.endsWith('/panel-retry-recovery.spec.tsx')) return;
      const edit = (before, after) => {
        if (code.split(before).length !== 2) throw Error('Unexpected fixture revision');
        code = code.replace(before, after);
      };
      edit("describe('Extensions readback', () => {", `$&
        let confirmRead: (reply: Response) => void;`);
      edit(".mockResolvedValueOnce(reply('installed'));",
        ".mockReturnValueOnce(new Promise<Response>(resolve => { confirmRead = resolve; }));");
      edit("finishOpening(reply('stale'));", `
        expect(document.querySelector('[data-attempt="old"][data-busy="false"] [data-test-install]:enabled')).not.toBeNull();
        confirmRead(reply('installed'));
        $&`);
      return code;
    },
  }] : [],
};
