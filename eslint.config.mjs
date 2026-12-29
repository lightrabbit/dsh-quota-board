import js from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const TS_FILES = ['src/**/*.ts', 'src/**/*.tsx', 'test/**/*.ts', 'test/**/*.tsx'];
const JS_FILES = ['scripts/**/*.mjs', 'scripts/**/*.js', 'test/**/*.js'];

const stylisticRules = stylistic.configs.customize({
    indent: 4,
    quotes: 'single',
    semi: true,
    jsx: true,
}).rules;

export default tseslint.config(
    {
        ignores: [
            'dist/**',
            'dist-test/**',
            'node_modules/**',
            'tmp/**',
            'skills/**',
            '**/*.d.ts',
        ],
    },
    ...tseslint.configs.recommended,
    {
        ...js.configs.recommended,
        files: JS_FILES,
        languageOptions: {
            globals: { ...globals.node },
        },
    },
    {
        files: [...TS_FILES, ...JS_FILES],
        plugins: { '@stylistic': stylistic },
        rules: {
            ...stylisticRules,
            // 三目表达式换行与二元缩进规则容易互相抢缩进，关闭前者；单行最多允许 2 条紧凑语句。
            '@stylistic/multiline-ternary': 'off',
            '@stylistic/max-statements-per-line': ['error', { max: 2 }],
            'curly': ['error', 'multi-line'],
            'eqeqeq': ['error', 'always', { null: 'ignore' }],
            'no-empty': ['error', { allowEmptyCatch: false }],
        },
    },
    {
        files: TS_FILES,
        rules: {
            '@typescript-eslint/no-explicit-any': 'error',
            '@typescript-eslint/ban-ts-comment': 'error',
            '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports', fixStyle: 'separate-type-imports' }],
            '@typescript-eslint/no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
        },
    },
    {
        // 测试期望值常写有容差比较的浮点字面量，不对测试 fixture 强加浮点精度规则；生产代码保持开启。
        files: ['test/**/*.ts', 'test/**/*.js'],
        rules: {
            'no-loss-of-precision': 'off',
        },
    },
    {
        files: JS_FILES,
        rules: {
            '@typescript-eslint/no-unused-vars': 'off',
            'no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
        },
    },
    {
        files: ['src/client/**/*.{ts,tsx}'],
        plugins: { 'react-hooks': reactHooks },
        rules: {
            'react-hooks/rules-of-hooks': 'error',
            'react-hooks/exhaustive-deps': 'error',
        },
    },
);
