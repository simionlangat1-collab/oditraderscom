// @ts-nocheck — vendored bot code with known upstream type gaps; see AGENTS.md
import React from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { botNotification } from '@/components/bot-notification/bot-notification';
import { notification_message } from '@/components/bot-notification/bot-notification-utils';
import { useStore } from '@/hooks/useStore';
import { localize } from '@deriv-com/translations';
import { useDevice } from '@deriv-com/ui';
import { TBlocklyEvents } from 'Types';
import LoadModal from '../../components/load-modal';
import SaveModal from '../dashboard/bot-list/save-modal';
import BotBuilderTourHandler from '../tutorials/dbot-tours/bot-builder-tour';
import QuickStrategy1 from './quick-strategy';
import WorkspaceWrapper from './workspace-wrapper';
import SuperAnalysisTool from './super-analysis-tool';
import matches_bot_xml from '@/xml/odi-matches.xml?raw';

const BotBuilder = observer(() => {
    const { dashboard, app, run_panel, toolbar, quick_strategy, blockly_store } = useStore();
    const { active_tab, active_tour, is_preview_on_popup } = dashboard;
    const { is_open } = quick_strategy;
    const { is_running } = run_panel;
    const { is_loading } = blockly_store;
    const is_blockly_listener_registered = React.useRef(false);
    const is_blockly_delete_listener_registered = React.useRef(false);
    const { isDesktop } = useDevice();
    const el_ref = React.useRef<HTMLInputElement | null>(null);

    const loadIconicBot = React.useCallback((xml: string) => {
        const workspace = window.Blockly?.derivWorkspace;
        if (!workspace || !xml) return false;

        try {
            workspace.clear();
            workspace.odt_is_matches_bot = false;
            window.Blockly.Xml.domToWorkspace(window.Blockly.utils.xml.textToDom(xml), workspace);
            workspace.strategy_to_load = xml;
            window.Blockly.getMainWorkspace().strategy_to_load = xml;
            workspace.clearUndo();
            workspace.cleanUp(0, 56);
            window.dispatchEvent(new Event('resize'));
            return true;
        } catch (error) {
            console.error('Failed to load Iconic Bot strategy:', error);
            return false;
        }
    }, []);

    // TODO: fix
    // const isMounted = useIsMounted();
    // const { data: remote_config_data } = useRemoteConfig(isMounted());
    let deleted_block_id: null | string = null;

    React.useEffect(() => {
        let retry_timer: ReturnType<typeof setTimeout> | null = null;
        let cancelled = false;

        const handleIconicBotRequest = (event: Event) => {
            const xml = (event as CustomEvent<{ xml?: string }>).detail?.xml;
            if (!xml) return;

            const tryLoad = () => {
                if (cancelled) return;
                if (loadIconicBot(xml)) return;
                retry_timer = setTimeout(tryLoad, 300);
            };

            tryLoad();
        };

        window.addEventListener('odt-open-iconic-bot', handleIconicBotRequest);

        return () => {
            cancelled = true;
            if (retry_timer) clearTimeout(retry_timer);
            window.removeEventListener('odt-open-iconic-bot', handleIconicBotRequest);
        };
    }, [loadIconicBot]);

    // Load Deriv's native, clean Matches workspace independently of Iconic Bot.
    React.useEffect(() => {
        let retry_timer: ReturnType<typeof setTimeout> | null = null;
        let cancelled = false;

        const loadMatchesBot = () => {
            const workspace = window.Blockly?.derivWorkspace;
            if (!workspace) return false;

            try {
                workspace.clear();
                workspace.odt_is_matches_bot = true;
                window.Blockly.Xml.domToWorkspace(
                    window.Blockly.utils.xml.textToDom(matches_bot_xml),
                    workspace
                );
                workspace.strategy_to_load = matches_bot_xml;
                window.Blockly.getMainWorkspace().strategy_to_load = matches_bot_xml;
                workspace.clearUndo();
                workspace.cleanUp(0, 56);
                window.dispatchEvent(new Event('resize'));
                return true;
            } catch (error) {
                console.error('Failed to load ODI Matches workspace:', error);
                return false;
            }
        };

        const handleMatchesBotRequest = () => {
            const tryLoad = () => {
                if (cancelled) return;
                if (loadMatchesBot()) return;
                retry_timer = setTimeout(tryLoad, 300);
            };
            tryLoad();
        };

        window.addEventListener('odt-open-matches-bot', handleMatchesBotRequest);
        return () => {
            cancelled = true;
            if (retry_timer) clearTimeout(retry_timer);
            window.removeEventListener('odt-open-matches-bot', handleMatchesBotRequest);
        };
    }, []);

    React.useEffect(() => {
        const workspace = window.Blockly?.derivWorkspace;
        if (workspace && is_running && !is_blockly_listener_registered.current) {
            is_blockly_listener_registered.current = true;
            workspace.addChangeListener(handleBlockChangeOnBotRun);
        } else {
            removeBlockChangeListener();
        }

        return () => {
            if (workspace && is_blockly_listener_registered.current) {
                removeBlockChangeListener();
            }
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [is_running]);

    const handleBlockChangeOnBotRun = (e: Event) => {
        const { is_reset_button_clicked } = toolbar;
        if (e.type !== 'selected' && !is_reset_button_clicked) {
            botNotification(notification_message().workspace_change);
            removeBlockChangeListener();
        } else if (is_reset_button_clicked) {
            removeBlockChangeListener();
        }
    };

    const removeBlockChangeListener = () => {
        is_blockly_listener_registered.current = false;
        window.Blockly?.derivWorkspace?.removeChangeListener(handleBlockChangeOnBotRun);
    };
    React.useEffect(() => {
        const workspace = window.Blockly?.derivWorkspace;
        if (workspace && !is_blockly_delete_listener_registered.current) {
            is_blockly_delete_listener_registered.current = true;
            workspace.addChangeListener(handleBlockDelete);
        }

        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [is_loading]);

    const handleBlockDelete = (e: TBlocklyEvents) => {
        const { is_reset_button_clicked, setResetButtonState } = toolbar;
        if (e.type === 'undo') {
            deleted_block_id = null;
            return;
        }
        if (e.type === 'delete' && !is_reset_button_clicked) {
            deleted_block_id = e.blockId;
        }
        if (e.type === 'selected' && deleted_block_id === e.oldElementId) {
            handleBlockDeleteNotification();
            deleted_block_id = null;
        }
        if (
            e.type === 'change' &&
            e.name === 'AMOUNT_LIMITS' &&
            e.newValue === '(min: 0.35 - max: 50000)' &&
            is_reset_button_clicked
        ) {
            setResetButtonState(false);
        }
    };

    const handleBlockDeleteNotification = () => {
        botNotification(notification_message().block_delete, {
            label: localize('Undo'),
            onClick: closeToast => {
                window.Blockly.derivWorkspace.undo();
                closeToast?.();
            },
        });
    };

    return (
        <>
            <div
                className={classNames('bot-builder', {
                    'bot-builder--active': active_tab === 1 && !is_preview_on_popup,
                    'bot-builder--inactive': is_preview_on_popup,
                    'bot-builder--tour-active': active_tour,
                })}
            >
                <div id='scratch_div' ref={el_ref}>
                    <WorkspaceWrapper />
                    <SuperAnalysisTool />
                </div>
            </div>
            {active_tab === 1 && <BotBuilderTourHandler is_mobile={!isDesktop} />}
            {/* removed this outside from toolbar becuase it needs to loaded seperately without dependency */}
            <LoadModal />
            <SaveModal />
            {is_open && <QuickStrategy1 />}
        </>
    );
});

export default BotBuilder;
