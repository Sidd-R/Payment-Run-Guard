import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', 'tests/cases/**', 'samples/**'] },
  ...tseslint.configs.recommended,
);
