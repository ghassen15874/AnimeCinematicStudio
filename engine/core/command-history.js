import { ValidationError } from './errors.js';

/**
 * Bounded generic Undo/Redo Command Stack for reversible Studio document mutations.
 * Preserves atomic persistence via caller-provided execute/undo callbacks or state snapshots.
 */
export class CommandHistory {
  constructor(options = {}) {
    this.maxDepth = Number.isInteger(options.maxDepth) && options.maxDepth >= 1 ? options.maxDepth : 100;
    this._undoStack = [];
    this._redoStack = [];
  }

  execute(command) {
    if (!command || typeof command.execute !== 'function' || typeof command.undo !== 'function') {
      throw new ValidationError('CommandHistory.execute requires { label, execute(), undo() }');
    }
    const result = command.execute();
    this._undoStack.push({
      label: command.label || 'edit',
      execute: command.execute,
      undo: command.undo,
      timestamp: new Date().toISOString()
    });
    if (this._undoStack.length > this.maxDepth) {
      this._undoStack.shift();
    }
    this._redoStack.length = 0;
    return result;
  }

  undo() {
    if (this._undoStack.length === 0) return { undone: false, label: null };
    const cmd = this._undoStack.pop();
    const result = cmd.undo();
    this._redoStack.push(cmd);
    return { undone: true, label: cmd.label, result };
  }

  redo() {
    if (this._redoStack.length === 0) return { redone: false, label: null };
    const cmd = this._redoStack.pop();
    const result = cmd.execute();
    this._undoStack.push(cmd);
    return { redone: true, label: cmd.label, result };
  }

  canUndo() {
    return this._undoStack.length > 0;
  }

  canRedo() {
    return this._redoStack.length > 0;
  }

  getSummary() {
    return {
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
      undoDepth: this._undoStack.length,
      redoDepth: this._redoStack.length,
      undoLabels: this._undoStack.map(c => c.label),
      redoLabels: this._redoStack.map(c => c.label)
    };
  }

  clear() {
    this._undoStack.length = 0;
    this._redoStack.length = 0;
  }
}
