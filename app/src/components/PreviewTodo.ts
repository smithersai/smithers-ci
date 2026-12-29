/** The visible list stops growing at its limit. Never reuse a draft ID still on screen. */
export function nextPreviewTodoId(todos: ReadonlyArray<{ readonly id: string }>): string {
  const visible = new Set(todos.map((todo) => todo.id))
  let next = todos.length + 1
  while (visible.has(`preview-todo-${next}`)) next++
  return `preview-todo-${next}`
}
