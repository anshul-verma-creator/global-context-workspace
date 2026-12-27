/**
 * Domain error hierarchy for the Global Context Workspace.
 * All errors are typed for structured handling.
 */

export class ContextWorkspaceError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(message: string, code: string, statusCode: number = 500, cause?: Error) {
    super(message, { cause });
    this.name = 'ContextWorkspaceError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class ValidationError extends ContextWorkspaceError {
  public readonly field?: string;

  constructor(message: string, field?: string) {
    super(message, 'VALIDATION_ERROR', 400);
    this.name = 'ValidationError';
    if (field !== undefined) {
      this.field = field;
    }
  }
}


export class NotFoundError extends ContextWorkspaceError {
  constructor(resource: string, id: string) {
    super(`${resource} not found: ${id}`, 'NOT_FOUND', 404);
    this.name = 'NotFoundError';
  }
}

export class StorageError extends ContextWorkspaceError {
  constructor(message: string, cause?: Error) {
    super(message, 'STORAGE_ERROR', 500, cause);
    this.name = 'StorageError';
  }
}

export class SecretDetectedError extends ContextWorkspaceError {
  constructor(description: string) {
    super(`Secret detected and blocked: ${description}`, 'SECRET_DETECTED', 400);
    this.name = 'SecretDetectedError';
  }
}

export class DuplicateEventError extends ContextWorkspaceError {
  public readonly eventId: string;

  constructor(eventId: string) {
    super(`Duplicate event: ${eventId}`, 'DUPLICATE_EVENT', 409);
    this.name = 'DuplicateEventError';
    this.eventId = eventId;
  }
}

export class TokenBudgetExceededError extends ContextWorkspaceError {
  public readonly budget: number;
  public readonly required: number;

  constructor(budget: number, required: number) {
    super(
      `Token budget exceeded: required ${required}, budget ${budget}`,
      'TOKEN_BUDGET_EXCEEDED',
      400,
    );
    this.name = 'TokenBudgetExceededError';
    this.budget = budget;
    this.required = required;
  }
}
