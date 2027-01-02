import { z } from "zod";
import { uuidSchema } from "./auth.validators";

export const MAX_COMMENTS_PAGE = 1000;
export const MAX_COMMENTS_LIMIT = 100;
export const MAX_COMMENT_BODY_LENGTH = 5000;

/**
 * Rejects embedded NUL bytes (`\u0000`) and unpaired UTF-16 surrogates that
 * PostgreSQL UTF-8 TEXT columns reject, while allowing all valid Unicode,
 * multilingual text, and emoji surrogate pairs.
 */
function isValidPostgresText(value: string): boolean {
  if (value.includes("\u0000")) {
    return false;
  }

  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return false;
      }
      i += 1; // skip valid low surrogate
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }

  return true;
}

/**
 * Plain-text comment body validator.
 * Security note: Comments are stored strictly as plain text (no HTML rendering
 * or transformation). Future frontend components MUST render comment bodies as
 * escaped text — never via `dangerouslySetInnerHTML` — to prevent stored XSS.
 */
export const commentBodySchema = z
  .string()
  .refine(
    isValidPostgresText,
    "Comment body contains invalid characters.",
  )
  .trim()
  .min(1, "Comment body cannot be empty.")
  .max(
    MAX_COMMENT_BODY_LENGTH,
    `Comment body must be ${MAX_COMMENT_BODY_LENGTH} characters or fewer.`,
  );

export const normalizedCommentUuidSchema = uuidSchema.transform((value) =>
  value.toLowerCase(),
);

export const createCommentSchema = z.strictObject({
  body: commentBodySchema,
});

export const updateCommentSchema = z.strictObject({
  body: commentBodySchema,
});

export const listCommentsQuerySchema = z.strictObject({
  page: z.coerce
    .number()
    .int("Page must be an integer.")
    .min(1, "Page must be at least 1.")
    .max(MAX_COMMENTS_PAGE, `Page must be ${MAX_COMMENTS_PAGE} or fewer.`)
    .default(1),
  limit: z.coerce
    .number()
    .int("Limit must be an integer.")
    .min(1, "Limit must be at least 1.")
    .max(MAX_COMMENTS_LIMIT, `Limit must be ${MAX_COMMENTS_LIMIT} or fewer.`)
    .default(20),
});

export type CreateCommentInput = z.infer<typeof createCommentSchema>;
export type UpdateCommentInput = z.infer<typeof updateCommentSchema>;
export type ListCommentsQuery = z.infer<typeof listCommentsQuerySchema>;
