import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'

/**
 * react-hooks v7 的 recommended 里塞进了整套「面向 React Compiler」的规则
 * （set-state-in-effect / refs / immutability / globals /
 *  preserve-manual-memoization / use-memo …）。
 *
 * 这些规则查的是「这段代码编译器编译不过」，不是「这段代码现在跑错了」。
 * 本项目没有启用 React Compiler，全开会一次性冒出 60+ 条：
 * 大部分是「effect 里拉完数据 setState」「测试宿主组件往 ref 上挂探针」这类
 * 有意为之的写法，逐条改既动不到行为又牵扯面很大。
 *
 * 所以这里只保留升级前就在跑的两条（rules-of-hooks / exhaustive-deps），
 * 其余显式置为 off —— 等真要上 compiler 时再按这批报错逐项评估。
 * 写成「白名单以外的全关」而不是手写一份 off 列表，
 * 是为了将来插件再加新规则时默认不静默生效。
 */
const KEPT_REACT_HOOKS = new Set([
  'react-hooks/rules-of-hooks',
  'react-hooks/exhaustive-deps',
])
const reactHooksRules = Object.fromEntries(
  Object.entries(reactHooks.configs.recommended.rules).map(([name, value]) => [
    name,
    KEPT_REACT_HOOKS.has(name) ? value : 'off',
  ]),
)

export default tseslint.config(
  // dist 是构建产物；script/tmp-tests 与 .tmp-check 是单测/类型检查的临时产物
  // （单测在退出时清理，但沙箱等环境可能清理失败而留下，被误当成源码 lint 出一堆假错误）
  // dist-server 同理：自托管入口的 esbuild 产物，里面带着源码里的 eslint-disable
  // 注释，引用的规则没应用到 .mjs 上，报一堆 "Definition for rule ... was not found"
  { ignores: ['dist', 'dist-server', 'script/tmp-tests', '.tmp-check'] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooksRules,
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
      // 下划线开头的变量/参数/捕获错误视为「有意保留」：
      // 回调签名里用不到的形参（如 (_, index) => ...）、catch 里故意忽略的错误。
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          args: 'all',
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrors: 'all',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
        },
      ],
      // NavigationAPI 里用 `const self = this` 是为了在嵌套回调中保留实例引用
      '@typescript-eslint/no-this-alias': ['error', { allowedNames: ['self'] }],
    },
  },
  {
    // 类型感知规则只对 src 开（tests/ / script/ / worker/ 暂不纳入，控制爆炸半径）。
    // type-checked lint 需要类型信息，走 projectService 自动按最近 tsconfig 匹配
    // （src 命中 tsconfig.app.json）。
    //
    // 已落地（2026-12-19 第 5 批之后）：
    // - no-floating-promises（2026-12-17 起对 src 全量生效；浮 Promise 未处理会被拦下）
    // - require-await：存量 42 处 —— 4 处业务代码根本不需要 async（已改回同步），
    //   38 处在 src/API/mock*（见下面「Mock 例外」）
    // - no-misused-promises：存量 56 处全部在调用点显式处理
    //   （`() => { void fn(); }`、表单/按钮包一层同步转发），没有靠 disable 注释绕过
    // - no-unnecessary-type-assertion（2026-12-20 第 11 批）：存量 86 处，
    //   85 处 `eslint --fix` 自动去掉（断言本就冗余，去后类型不变）、1 处泛型调用
    //   改为显式传类型参数；全量启用后零 disable。
    //
    // - no-unsafe-*（2026-12-20 第 11 批）：存量 68 处（assignment 34 / member-access 21 /
    //   argument 7 / return 6 / call 0），逐类修掉 —— 裸 `response.json()` / `JSON.parse()`
    //   补类型或 `as` 到契约形状；MessageEvent.data 解构前先收窄；`new Array<T>(n)` 显式泛型；
    //   `Array.isArray` 对 readonly 数组的窄化用必要断言。全量启用后零 disable。
    //
    // 仍未启用（整包 recommendedTypeChecked 余量）：其余规则，另行排期。
    // ⚠️ 以后再改 files/ignores 前先想清楚：被排除的目录里新写的浮 Promise 不会再有人拦。
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/require-await': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/no-unnecessary-type-assertion': 'error',
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/no-unsafe-call': 'error',
    },
  },
  {
    // 例外：src/API/mock*（内存 Mock API）用同步状态实现整套异步接口，
    // 每个方法在 interface 上都声明返回 Promise。这里 `async` 的唯一职责是
    // 把同步返回值 / 同步抛错统一包成 Promise，保持与真实 API 相同的 resolve/reject
    // 时序；方法体里并没有可 await 的东西。强行去掉 async 会让部分分支变成同步
    // throw，还要给每个返回值手工包 Promise.resolve，更容易和真实接口行为分叉。
    // 只对 Mock 实现关闭，真实业务代码仍全量启用 require-await。
    files: ['src/API/mock.ts', 'src/API/mock/**/*.ts'],
    rules: {
      '@typescript-eslint/require-await': 'off',
    },
  },

  // 分层依赖红线（两条，互为反向）。
  //
  // 起因是一个具体的坑：src/hooks/useBookmarkImport.ts 为了用一个 38 行的
  // 并发限流纯函数，从 ../API/methods/transfer 值导入 —— 结果把 1600+ 行、
  // 含 D1 SQL 的后端方法层整个拉进了前端依赖图。人眼 review 抓不住这种越界，
  // 所以落成规则。函数已抽到 src/utils/concurrency.ts，transfer 保留再导出。
  //
  // 两个细节：
  // 1) allowTypeImports 必须开着。`import type { OpsStats } from "../API/methods/audit"`
  //    只带走类型，不产生运行时边，编译后被擦掉，是合法且推荐的用法
  //    （StatsPanel.tsx 就靠这条）。封的是「值导入」。
  // 2) 用 group 通配而不是 paths 白名单 —— paths 是精确名匹配，
  //    漏一个 API/methods/xxx 就等于没防住，而方法层是会继续长新文件的。
  //    （注意：本段用行注释而不是块注释 —— 块注释里出现 `**/` 会因为其中的
  //    `*/` 提前闭合注释，把配置文件本身写坏，实测过。）
  //    实测匹配走 gitignore 语义（ESLint 内部用 ignore 包），
  //    `**/API/methods/*` 能命中 `../API/methods/notes/notesImpl` 这种多级路径。
  {
    // 前端：组件/钩子/页面不许直接引后端方法层。
    // 要类型 → import type；要逻辑 → 先把纯函数抽到 src/utils/ 再引。
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/API/methods/*',
                '**/API/methods',
                '**/API/navigationApi',
              ],
              allowTypeImports: true,
              message:
                '组件/钩子不许直接引后端方法层（会把 D1 SQL 与整条后端依赖链拖进前端图）。要类型就用 import type；要逻辑就先抽到 src/utils/。',
            },
          ],
        },
      ],
    },
  },
  {
    // 反向：worker 只许依赖 src/API（业务层），不许回头依赖 UI 层。
    // 刻意不封 src/API —— worker/routes/*.ts 引 ../../src/API/navigationApi
    // 是既有的、必要的一条边，封了就得满地 disable。
    files: ['worker/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/src/components/*',
                '**/src/hooks/*',
                '**/src/context/*',
              ],
              allowTypeImports: true,
              message: 'worker 只许依赖 src/API（业务层），不许依赖 UI 层。',
            },
          ],
        },
      ],
    },
  },
)
