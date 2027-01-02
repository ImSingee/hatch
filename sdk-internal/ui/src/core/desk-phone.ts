/**
 * Whether a shell's own UI draws in the Desk's design on iOS and Android
 * instead of the platform's habits. An App never does: this file says no,
 * and the platform UI's build writes its own copy that says yes
 * (`packages/hatch-platform-ui/scripts/prepare.ts`).
 */
export const DESK_ON_PHONES: boolean = false;
