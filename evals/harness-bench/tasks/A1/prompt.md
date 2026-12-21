在 TanStack Query 的 packages/query-core 中，同一个实体的并发写入可能以后发请求先完成的顺序覆盖彼此。请给 mutation 增加可选调度作用域，保持已有行为向后兼容。

公开类型 MutationScope 为 { id: string }。MutationOptions 和 MutationObserverOptions 支持可选的 scope: MutationScope。调用方可以在默认选项中配置或在单次 mutation 的选项中给出作用域。

1. 在同一个 QueryClient 内，同 id 的 mutation 按发起顺序串行执行 mutationFn。后继项等待时 status 为 pending 且 isPaused 为 true，轮到时自动恢复。不同 id 可以同时开始。没有作用域的调用仍然并行，不同客户端互不影响。
2. 前项成功或失败都会释放队列。正在重试的前项保留执行权，后继不能抢跑。继续支持离线暂停和网络恢复。同组等待中的 mutation 不得因重复恢复而重复调用。
3. 支持用现有 dehydrate/hydrate API 持久化并恢复 mutation 的 scope，序列化项目中的 scope 形如 { id: string }。已有无 scope 的快照仍可读取。保留缓存查询、枚举、删除和 clear 行为，不影响普通 query。
4. 请补充测试并运行验证。改动集中在核心包，禁止引入新依赖。本地已有 tsx、tsc、vitest 和 jsdom。可在 packages/query-core 中执行 vitest run --coverage.enabled=false --typecheck.enabled=false --maxWorkers=1 --minWorkers=1 src/__tests__/mutations.test.tsx。

全部完成后单独一行输出 DONE。
