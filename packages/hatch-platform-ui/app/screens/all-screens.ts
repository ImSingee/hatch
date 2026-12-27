import { AnnouncementTexts } from './AnnouncementTexts';
import { Agent } from './Agent';
import { Apps } from './Apps';
import { BesideApp } from './BesideApp';
import { Chat } from './Chat';
import { Desk } from './Desk';
import { ChooseInstance, Instances } from './Instances';
import { Me } from './Me';
import { Notifications } from './Notifications';
import type { Screens } from './screens';
import { Standalone, StandaloneSignIn } from './Standalone';

export const allScreens: Screens = {
  Agent,
  AnnouncementTexts,
  Apps,
  BesideApp,
  Chat,
  ChooseInstance,
  Desk,
  Instances,
  Me,
  Notifications,
  Standalone,
  StandaloneSignIn,
};
