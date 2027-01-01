import { AboutHatch } from './AboutHatch';
import { Account } from './Account';
import { AiProviders } from './AiProviders';
import { AnnouncementTexts } from './AnnouncementTexts';
import { Agent } from './Agent';
import { AgentRunner } from './AgentRunner';
import { Appearance } from './Appearance';
import { AppMarkdown } from './app-markdown';
import { AppPartPage } from './AppPart';
import { Apps } from './Apps';
import { Backends } from './Backends';
import { BesideApp } from './BesideApp';
import { Builder } from './Builder';
import { Chat } from './Chat';
import { Desk } from './Desk';
import { Executions } from './Executions';
import { ChooseInstance, Instances } from './Instances';
import { ManageApp } from './desk/ManageApp';
import { Me } from './Me';
import { NewChat } from './NewChat';
import { Notifications } from './Notifications';
import { QuickChat } from './QuickChat';
import type { Screens } from './screens';
import { Standalone, StandaloneSignIn } from './Standalone';
import { Tailscale } from './Tailscale';
import { DeliverySettings } from './DeliverySettings';
import { Tasks } from './Tasks';
import { Users } from './Users';

export const allScreens: Screens = {
  AboutHatch,
  Account,
  Agent,
  AgentRunner,
  AiProviders,
  AnnouncementTexts,
  AppMarkdown,
  AppPart: AppPartPage,
  Appearance,
  Apps,
  Backends,
  BesideApp,
  Builder,
  Chat,
  ChooseInstance,
  Desk,
  Executions,
  Instances,
  ManageApp,
  Me,
  NewChat,
  Notifications,
  QuickChat,
  Standalone,
  StandaloneSignIn,
  Tailscale,
  DeliverySettings,
  Tasks,
  Users,
};
