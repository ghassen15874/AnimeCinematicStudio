/**
 * Typed structured errors for AnimeCinematicStudio (Milestones 2 & 3).
 */

export class StudioError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends StudioError {
  /**
   * @param {string} message
   * @param {Array<{ path: string, message: string, code?: string }>} [issues]
   */
  constructor(message, issues = []) {
    super('VALIDATION_ERROR', message, { issues });
    this.issues = issues;
  }
}

export class SceneIsolationError extends StudioError {
  constructor(message, details = {}) {
    super('SCENE_ISOLATION_ERROR', message, details);
  }
}

export class AssetError extends StudioError {
  constructor(code, message, details = {}) {
    super(code, message, details);
  }
}
