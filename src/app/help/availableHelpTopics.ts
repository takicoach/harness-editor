import { buildHelpTopics, type HelpTopicExtension } from './helpTopics';

const track = import.meta.glob<HelpTopicExtension>('./trackHelpTopics.ts', { eager: true, import: 'default' });
const paid = import.meta.glob<HelpTopicExtension>('./paidHelpTopics.ts', { eager: true, import: 'default' });
export const AVAILABLE_HELP_TOPICS = buildHelpTopics(track['./trackHelpTopics.ts'], paid['./paidHelpTopics.ts']);
