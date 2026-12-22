/** The gate could not run; the message is the one-line reason. */
export class GateRefused extends Error {}
/** The run was told to stop while a gate ran: it gives no verdict. */
export class GateStopped extends Error {}
/** No project around the folder; the message is the stderr line after "asf: ". */
export class NotSetUp extends Error {}
