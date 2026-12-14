// @ts-check
/**
 * Undo/redo on top of invertible operations.
 *
 * Each call to `transact` is one undo step. Continuous gestures (dragging a
 * shape, scrubbing a number field) pass a `coalesce` key: consecutive
 * transactions with the same key fold into a single step, so one drag is
 * undone in one go.
 */
import { applyOps } from './ops.js';

/** @typedef {import('./document.js').DesignDocument} DesignDocument */
/** @typedef {import('./ops.js').Op} Op */

/**
 * @typedef {{ label: string, redo: Op[], undo: Op[], coalesce?: string }} HistoryEntry
 * @typedef {{ kind: 'transact' | 'undo' | 'redo', label: string }} ChangeEvent
 */

export class History {
  /**
   * @param {DesignDocument} doc
   * @param {{ limit?: number }} [options] how many steps to keep
   */
  constructor(doc, { limit = 500 } = {}) {
    this.doc = doc;
    this.limit = limit;
    /** @type {HistoryEntry[]} */
    this.undoStack = [];
    /** @type {HistoryEntry[]} */
    this.redoStack = [];
    /** @type {Set<(event: ChangeEvent) => void>} */
    this.listeners = new Set();
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  /** @param {(event: ChangeEvent) => void} fn @returns {() => void} unsubscribe */
  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * Apply operations as one undoable step. Nothing changes if any of them fails.
   * @param {Op[]} ops
   * @param {{ label?: string, coalesce?: string }} [options]
   */
  transact(ops, { label = 'Edit', coalesce } = {}) {
    if (ops.length === 0) return;
    const inverses = applyOps(this.doc, ops);
    const undo = inverses.reverse();
    const last = this.undoStack[this.undoStack.length - 1];

    if (coalesce !== undefined && last && last.coalesce === coalesce && this.redoStack.length === 0) {
      last.redo = last.redo.concat(ops);
      last.undo = undo.concat(last.undo);
    } else {
      this.undoStack.push({ label, redo: [...ops], undo, coalesce });
      if (this.undoStack.length > this.limit) this.undoStack.shift();
    }
    this.redoStack = [];
    this.emit({ kind: 'transact', label });
  }

  /** Stop the current step from absorbing later transactions with the same key. */
  seal() {
    const last = this.undoStack[this.undoStack.length - 1];
    if (last) delete last.coalesce;
  }

  undo() {
    const entry = this.undoStack.pop();
    if (!entry) return false;
    applyOps(this.doc, entry.undo);
    delete entry.coalesce;
    this.redoStack.push(entry);
    this.emit({ kind: 'undo', label: entry.label });
    return true;
  }

  redo() {
    const entry = this.redoStack.pop();
    if (!entry) return false;
    entry.undo = applyOps(this.doc, entry.redo).reverse();
    this.undoStack.push(entry);
    this.emit({ kind: 'redo', label: entry.label });
    return true;
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
  }

  /** @param {ChangeEvent} event */
  emit(event) {
    for (const fn of this.listeners) fn(event);
  }
}
