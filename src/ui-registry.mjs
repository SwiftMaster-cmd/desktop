import {getDesktopTools, registeredViews} from './desktop-views.mjs';
import {AppError} from './item.mjs';

// Code metadata only. Never derive this inventory from a user's rendered records.
const definitions = {
 photos: ['photos-screen',['photo-search-form','photo-results','photo-health'],['search_photo_metadata','get_photo_search','get_photo_capabilities','request_photo_operation','get_photo_operation','get_data_hub_status'],['Private Firebase search requests and bounded metadata receipts','Restricted Immich key on the Linux laptop','Original photos remain in private Tailscale Immich']],
 music: ['music-screen',['music-open','music-status'],[],['Navidrome on the Linux laptop, private to your Tailscale network','Login stays on the laptop','Music files live in ~/Music']],
 cognitive: ['cognitive-screen', [], ['run_cognitive_recall','get_cognitive_operation_registry','get_cognitive_operation','get_cognitive_operation_history','update_cognitive_operation','link_cognitive_operation_receipt'], ['Existing account-scoped intelligence heartbeat archive','Versioned contracts and original receipts; explicit algorithmic Recall only']],
 finance: ["finance-screen", [], ["get_onepay_status","get_onepay_snapshot","request_onepay_refresh","publish_onepay_snapshot"], ["Owner-scoped Firebase finance snapshots","Authorized Linux OnePay MCP client; host must be running"]],
 heartbeat: ['heartbeat-screen', [], ['get_heartbeat_summary','get_activity_stream','get_intelligence_work','run_intelligence_heartbeat','get_intelligence_execution_receipts'], ['Account-scoped event history and source checkpoints','Native Sites cloud schedule','Existing Site AI key and explicit source-sharing settings']],
 compositions: ['compositions-screen', [], ['list_compositions','get_composition','get_composition_context','execute_composition','get_composition_dependencies','get_composition_freshness','record_composition_feedback','record_composition_experience'], ['Account-scoped composition definitions, revisions and execution receipts','Original authorized data sources','Existing context capture and source-version checks']],
 home: ['home-screen', ['home-dashboard'], ['list_reminders','list_calendar_events','get_data_hub_status','get_icloud_connection'], ['Authorized notes and shortcuts','Firebase Desktop reminders and events','Connection status checks']],
 antigravity: ['claude-screen', [], [], ['Owner-only laptop host over Tailscale','Installed Antigravity CLI (agy) on the laptop','Saved Antigravity conversations, streamed tool progress and modes']],
 codex: ['codex-screen', [], [], ['Owner-only laptop host over Tailscale','Installed Codex app-server and existing ChatGPT login','Native Codex conversations, approval prompts and sandbox']],
 claude: ['claude-screen', [], [], ['Laptop local host, owner-only over Tailscale','Claude Code CLI on the laptop','Login shell on the laptop']],
 search: ['search-screen', ['home-search','home-results'], [], ['Local tool catalogue','Authorized notes and shortcuts']],
 tools: ['tools-screen', ['tools-grid','bottom-bar-customizer'], [], ['Shared Desktop tool catalogue','Browser navigation preferences']],
 development: ['development-screen', ['codex-review-panel','development-evidence-panel'], ['get_development_overview','get_development_graph','get_development_item','submit_feature_request','update_development_item','get_development_history','get_development_review','get_development_upgrade_status'], ['Live MCP catalogue','Account-scoped development proposals and run receipts']],
 environments: ['environments-screen', [], ['list_environments','get_environment_wall','create_environment','add_person_to_environment','record_environment_event','link_record_to_environment'], ['Firebase environments','Explicit record and contact links']],
 timeline: ['timeline-screen', [], ['get_life_timeline','capture_structured_data','record_experience','record_current_context','record_future_intention','capture_conversation','import_context_records'], ['Firebase timeline records','Explicit capture sources']],
 radar: ['radar-screen', [], ['get_discovery_radar','publish_discovery_radar','get_site_ai_status','generate_desktop_insights'], ['Firebase discovery cards','Optional configured AI service']],
 context: ['context-screen', [], ['get_living_context','get_context_record','search_living_context','create_context_record','update_context_record','get_context_history','get_context_review_queue','get_living_context_dashboard','get_intelligence_refresh_status'], ['Firebase Living Context and revisions','Assistant-published intelligence']],
 integration: ['integration-screen', ['ui-registry-panel','ui-registry-page','ui-registry-detail'], ['get_capabilities','get_schema','get_ui_registry'], ['Code roadmap','Live MCP catalogue','Shared Desktop view registry']],
 foundations: ['foundations-screen', ['foundation-search','foundation-grid','foundation-new'], ['list_foundations','get_foundation','create_foundation','update_foundation','get_foundation_history'], ['Firebase Foundations and revisions','Explicit note and contact references']],
 connections: ['connections-screen', ['laptop-data-hub','system-status','system-metrics','icloud-status'], ['get_data_hub_status','list_connection_sources','get_connection_source_snapshot','request_connection_source_refresh','publish_data_hub_report','get_system_report','get_icloud_connection','read_icloud_data','get_icloud_record','create_icloud_record','update_icloud_record'], ['Account-owned Firebase source hub; native Linux MCP host must be running','Legacy system reporter','Separately authorized iCloud Calendar and Contacts']],
 analytics: ['analytics-screen', ['stats-data','analytics-connections','implementation-tracker'], ['get_connection_status'], ['Account record counts','Code implementation tracker','Connection status checks']],
 notes: ['library-screen', ['notes-browser','search','item-grid'], ['list_notes','create_note','update_note','archive_note'], ['Firebase saved items','Shared note reader and editor']],
 shortcuts: ['library-screen', ['notes-browser','search','item-grid'], ['list_shortcuts','create_shortcut','update_shortcut','archive_shortcut'], ['Firebase saved items','Shared saved-item editor']],
 all: ['library-screen', ['notes-browser','search','item-grid'], ['list_desktop_items','create_desktop_item','update_desktop_item','archive_desktop_item'], ['Firebase saved items']],
 pinned: ['library-screen', ['notes-browser','search','item-grid'], ['list_desktop_items','update_desktop_item'], ['Firebase saved-item pinned flag']],
 trash: ['library-screen', ['notes-browser','item-grid'], ['list_desktop_items','update_desktop_item'], ['Firebase archived saved items','Recoverable archive state']],
 reminders: ['organizer-screen', ['planner-switch'], ['list_reminders','create_reminder','update_reminder'], ['Firebase Desktop reminders','Explicit note and contact links']],
 calendar: ['organizer-screen', ['planner-switch'], ['list_calendar_events','create_calendar_event','update_calendar_event'], ['Firebase Desktop events','Explicit note and contact links']],
 contacts: ['people-tool', [], ['list_contacts','create_contact','update_contact'], ['Firebase Desktop contacts','Explicit vCard imports']],
 harvest: ['people-tool', [], ['get_harvest_form','update_harvest','update_harvest_quality'], ['Firebase Desktop contacts and Harvest checkpoints']],
 settings: ['settings-screen', ['allow-zoom','chatgpt-check','sidebar-export'], ['get_connection_status','get_site_ai_status'], ['Browser appearance and mobile preferences','Account connection configuration']]
};
const pageId = view => `ui.page.${view}`;
const componentId = id => `ui.component.${id}`;
const components = {
 'home-dashboard':'Read today, pinned and recent items, connection health and favourite tools', 'home-search':'Search tools, notes and shortcuts', 'home-results':'Open matching tools and saved items',
 'tools-grid':'Open tools; customize sidebar and bottom-bar pins', 'bottom-bar-customizer':'Choose and reorder bottom-bar tools',
 'codex-review-panel':'Inspect upgrade status, run evidence and owner controls',
 'development-evidence-panel':'Inspect reported run timing, source, checks and publication receipts',
 'ui-registry-panel':'Inspect the registered UI inventory', 'ui-registry-page':'Choose a registered page', 'ui-registry-detail':'Read page IDs, controls and backend associations',
 'foundation-search':'Search Foundations', 'foundation-grid':'Inspect Foundations records', 'foundation-new':'Create a Foundation',
 'system-status':'Read reporter freshness', 'system-metrics':'Inspect recent computer metrics', 'icloud-status':'Read website iCloud connection status',
 'stats-data':'Inspect account counts', 'analytics-connections':'Inspect connection metadata', 'implementation-tracker':'Inspect implementation coverage',
 'notes-browser':'Choose a saved-item collection or workspace', 'search':'Search saved-item titles and content', 'item-grid':'Open saved items in the reader',
 'planner-switch':'Switch between Desktop reminders and calendar',
 'allow-zoom':'Choose the mobile zoom preference', 'chatgpt-check':'Check the ChatGPT link', 'sidebar-export':'Export notes and shortcuts'
};

export const uiRegistryTools = [{
 name:'get_ui_registry',
 description:'Read registered Desktop pages, component IDs, safe routes, navigation, backend action associations and responsive behavior. Code inventory only: no rendered records, session state, screenshots or provider authorization. Cite page/component IDs in UI proposals; use get_schema for action inputs.',
 inputSchema:{type:'object',properties:{pageId:{type:'string',enum:registeredViews.map(pageId)}},additionalProperties:false},
 annotations:{readOnlyHint:true}
}];

export function getUIRegistry(tools, args = {}) {
 if (!args || typeof args!=='object' || Array.isArray(args) || Object.keys(args).some(key=>key!=='pageId'))
  throw new AppError(400,'Use only an optional registered pageId from get_ui_registry. Arbitrary URLs are not supported.');
 if (args.pageId!==undefined && (typeof args.pageId!=='string' || !registeredViews.some(view=>pageId(view)===args.pageId)))
  throw new AppError(400,'Unknown pageId. Call get_ui_registry without pageId to list registered pages.');
 const live = new Map(tools.map(tool=>[tool.name,tool]));
 const catalogue = new Map(getDesktopTools(true).map(tool=>[tool.view,tool]));
 const pages = registeredViews.filter(view=>!args.pageId||pageId(view)===args.pageId).map(view=>{
  const [root, ids, actions, dependencies] = definitions[view];
  const tool = catalogue.get(view);
  const parent = ['home','tools','settings'].includes(view)?null:['all','pinned','trash'].includes(view)?'notes':'tools';
  return {
   id:pageId(view), view, title:tool?.name??({home:'Home',tools:'Tools',all:'Notes & shortcuts'}[view]),
   route:`/?view=${view}`, purpose:tool?.detail??(view==='home'?'Search and open Desktop content':view==='tools'?'Find and organize Desktop tools':'Browse notes and shortcuts together'),
   parentPageId:parent?pageId(parent):null,
   navigationPageIds:(view==='home'?['tools','settings']:view==='tools'?getDesktopTools(true).map(t=>t.view):['home','tools','settings']).filter(target=>target!==view).map(pageId),
   components:[root,...ids].map(id=>({id:componentId(id),selector:`#${id}`,purpose:components[id]??'Page content and available controls',availability:id==='development-evidence-panel'?'Mounted when the Upgrade evidence tab is selected':id==='codex-review-panel'||id.startsWith('ui-registry-')?'Mounted when this page loads':'Present in the application shell; visible when its view is selected'})),
   actions:actions.filter(name=>live.has(name)).map(name=>({name,readOnly:live.get(name).annotations?.readOnlyHint===true,association:'Related backend capability; UI and connector may use different transport paths',schemaTool:'get_schema'})),
   dependencies,
   responsive:{route:'Same registered route on mobile and desktop',navigation:'Desktop sidebar; mobile menu and customizable bottom bar',content:view==='tools'?'Tool grid reflows to two columns at widths up to 400px':view==='notes'||view==='shortcuts'?'Open an item to read; editing is a separate action':'Details and secondary actions expand on demand'},
   sharedComponentNotice:['library-screen','organizer-screen','people-tool'].includes(root)?'This root is shared by related views; select the page route to establish its mode.':null
  };
 });
 return {schemaVersion:1,source:'Shared code registry used by the Desktop launcher and route allowlist',pages,alternateInterfaces:[{id:'ui.interface.presence',route:'/presence/',title:'Presence',rootSelector:'#presence-root',purpose:'Dedicated Pixel/mobile glance and progressive-disclosure interface sharing Desktop identity and canonical data',navigation:'Talk, Today, saved notes/photo metadata and source status sheets; advanced management links to Desktop',websiteActions:['POST /api/ai/chat'],actions:['get_living_context_dashboard','get_discovery_radar','get_data_hub_status','search_photo_metadata','get_photo_search'].filter(name=>live.has(name)),offline:'Caches public shell assets only; no personal API responses or credentials',limitations:['Text chat uses the server-side saved-key endpoint; no voice runtime','No automatic microphone, location, telemetry or screen wake lock','Original source authorization and laptop availability remain required']}],
  disclosure:'Code inventory, not a rendered inspection or proof of connected providers. No personal content, saved preferences or session state is read. Account authorization still applies to every data action.',
  proposalReferences:'Cite page.id and component.id. Resolve only the registered relative route; never substitute an arbitrary URL.',
  unregisteredRoutes:'User workspace names and individual record routes are intentionally excluded because they may contain personal content.',
  unsupported:['Rendered UI inspection','Automated screenshots','Computed accessibility or layout diagnostics']};
}
