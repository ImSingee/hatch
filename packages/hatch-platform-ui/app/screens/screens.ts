/**
 * The screens that come with the entry: a native package holds them all
 * (`all-screens.ts`), a page in a browser loads each when it is first shown
 * (`lazy-screens.tsx`). What `Root` imports itself is in the first download
 * of a browser, so it must not import these but for their types.
 */
import type { AboutHatch } from './AboutHatch';
import type { Account } from './Account';
import type { AnnouncementTexts } from './AnnouncementTexts';
import type { Agent } from './Agent';
import type { AgentRunner } from './AgentRunner';
import type { AiProviders } from './AiProviders';
import type { Appearance } from './Appearance';
import type { AppMarkdown } from './app-markdown';
import type { AppPartPage } from './AppPart';
import type { Apps } from './Apps';
import type { Backends } from './Backends';
import type { BesideApp } from './BesideApp';
import type { Builder } from './Builder';
import type { Chat } from './Chat';
import type { Desk } from './Desk';
import type { ChooseInstance, Instances } from './Instances';
import type { Executions } from './Executions';
import type { ManageApp } from './desk/ManageApp';
import type { Me } from './Me';
import type { NewChat } from './NewChat';
import type { Notifications } from './Notifications';
import type { QuickChat } from './QuickChat';
import type { Standalone, StandaloneSignIn } from './Standalone';
import type { Tailscale } from './Tailscale';
import type { DeliverySettings } from './DeliverySettings';
import type { Tasks } from './Tasks';
import type { Users } from './Users';

/** The pages of the settings, which Me shows. */
export type SettingsScreens = {
  AboutHatch: typeof AboutHatch;
  Account: typeof Account;
  AgentRunner: typeof AgentRunner;
  AiProviders: typeof AiProviders;
  Appearance: typeof Appearance;
  Backends: typeof Backends;
  Builder: typeof Builder;
  Tailscale: typeof Tailscale;
  DeliverySettings: typeof DeliverySettings;
  Users: typeof Users;
};

export type Screens = SettingsScreens & {
  Agent: typeof Agent;
  AnnouncementTexts: typeof AnnouncementTexts;
  AppMarkdown: typeof AppMarkdown;
  AppPart: typeof AppPartPage;
  Apps: typeof Apps;
  BesideApp: typeof BesideApp;
  Chat: typeof Chat;
  ChooseInstance: typeof ChooseInstance;
  Desk: typeof Desk;
  Executions: typeof Executions;
  Instances: typeof Instances;
  ManageApp: typeof ManageApp;
  Me: typeof Me;
  NewChat: typeof NewChat;
  Notifications: typeof Notifications;
  QuickChat: typeof QuickChat;
  Standalone: typeof Standalone;
  StandaloneSignIn: typeof StandaloneSignIn;
  Tasks: typeof Tasks;
};
