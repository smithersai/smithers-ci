import { expect, it } from "vitest"
import { nextPreviewTodoId } from "../app/src/components/PreviewTodo.ts"
import { FACTORY_LIST_LIMIT } from "../app/src/data/FactorySnapshot.ts"

it("preserves the initial numbering and skips IDs already in the snapshot", () => {
  expect(nextPreviewTodoId([])).toBe("preview-todo-1")
  expect(nextPreviewTodoId([{ id: "todo-1" }])).toBe("preview-todo-2")
  expect(nextPreviewTodoId([{ id: "preview-todo-3" }, { id: "preview-todo-4" }])).toBe("preview-todo-5")
})

it("keeps new preview drafts distinct as the visible list rolls over", () => {
  let todos = Array.from({ length: FACTORY_LIST_LIMIT }, (_, i) => ({ id: `todo-${i}` }))
  for (let i = 0; i < 2 * FACTORY_LIST_LIMIT; i++) {
    const id = nextPreviewTodoId(todos)
    expect(todos.some((todo) => todo.id === id)).toBe(false)
    todos = [{ id }, ...todos].slice(0, FACTORY_LIST_LIMIT)
  }
})
