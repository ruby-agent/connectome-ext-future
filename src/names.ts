/**
 * Every name this package puts into a host: the package's own, its module's
 * (which prefixes its tool: `future--note`), its injection namespace (the
 * participant `system_context:<namespace>` of a placed row), its log state
 * and its panel. Dreams are a separate package
 * (@ruby-agent/connectome-ext-dreams) whose names are all `dreams`, so the
 * two can be loaded together.
 */
export const PACKAGE_NAME = '@ruby-agent/connectome-ext-future';
/** The package's name without its scope: log lines. */
export const SHORT_NAME = 'connectome-ext-future';
export const LOG_TAG = `[${SHORT_NAME}]`;

export const FUTURE_MODULE = 'future';

/** Stored-injection namespace of the placed rows. */
export const FUTURE_NAMESPACE = 'future';

/** Module log state (`modules/future/events` in the session store). */
export const FUTURE_LOG = 'events';

/** Panel id (S3, when the host offers registerPanel): a main-area tab. */
export const FUTURE_PANEL = 'future';
export const FUTURE_PANEL_LABEL = 'Future';
