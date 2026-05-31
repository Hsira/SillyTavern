import { getContext, extension_settings, renderExtensionTemplateAsync, saveMetadataDebounced } from '../../extensions.js';
import {
    eventSource,
    event_types,
    generateQuietPrompt,
    isGenerating,
    name1,
    name2,
    characters,
    chat,
    this_chid,
    selected_group,
    saveChatConditional,
    getRequestHeaders,
} from '../../../script.js';
import { t, addLocaleData, getCurrentLocale } from '../../i18n.js';
import { debounce } from '../../utils.js';

const MODULE_NAME = 'social_chat';

const i18nData = {
    'social_chat_status_disabled': '已禁用',
    'social_chat_status_enabled': '运行中',
    'social_chat_status_sending': '发送中...',
};

let settings = {
    enabled: false,
    interval: 5,
    maxMessages: 3,
    maxLength: 100,
    delay: 3,
    style: 'lively',
    customPrompt: '',
};

let timerId = null;
let isSending = false;

const defaultSettings = { ...settings };

const stylePrompts = {
    lively: '保持活泼俏皮的聊天风格，消息短小精悍，充满活力和趣味性。使用轻松的语气和可爱的表达。',
    gentle: '保持温柔体贴的聊天风格，消息充满关爱和温暖。用词柔和细腻，表达关心。',
    casual: '保持轻松随意的聊天风格，消息自然随意，像朋友聊天一样。不需要太正式。',
    caring: '保持关心关怀的聊天风格，消息展现对对方的关心和关注。询问对方的状态。',
    curious: '保持好奇有趣的聊天风格，消息充满好奇心，问有趣的问题，引发对话。',
};

function loadSettings() {
    if (Object.keys(extension_settings[MODULE_NAME]).length === 0) {
        Object.assign(extension_settings[MODULE_NAME], defaultSettings);
    }

    for (const key of Object.keys(defaultSettings)) {
        if (extension_settings[MODULE_NAME][key] === undefined) {
            extension_settings[MODULE_NAME][key] = defaultSettings[key];
        }
    }

    Object.assign(settings, extension_settings[MODULE_NAME]);
    applySettingsToUI();
}

function applySettingsToUI() {
    $('#social_chat_enabled').prop('checked', settings.enabled).trigger('change');
    $('#social_chat_interval').val(settings.interval);
    $('#social_chat_max_messages').val(settings.maxMessages);
    $('#social_chat_max_length').val(settings.maxLength);
    $('#social_chat_delay').val(settings.delay);
    $('#social_chat_style').val(settings.style);
    $('#social_chat_custom_prompt').val(settings.customPrompt || '');

    updateStatus();
    updateToggleState();
}

function updateToggleState() {
    const container = $('#social-chat-settings');
    if (container.length && settings.enabled) {
        container.addClass('enabled');
    } else if (container.length) {
        container.removeClass('enabled');
    }
}

function updateStatus() {
    const statusText = $('#social_chat_status_text');
    if (!statusText.length) return;
    
    if (!settings.enabled) {
        statusText.text(t`${'已禁用'}`).removeClass('active sending');
    } else if (isSending) {
        statusText.text(t`${'发送中...'}`).removeClass('active').addClass('sending');
    } else {
        statusText.text(t`${'运行中'}`).addClass('active').removeClass('sending');
    }
}

function saveSettings() {
    settings.interval = parseInt($('#social_chat_interval').val()) || 5;
    settings.maxMessages = parseInt($('#social_chat_max_messages').val()) || 3;
    settings.maxLength = parseInt($('#social_chat_max_length').val()) || 100;
    settings.delay = parseInt($('#social_chat_delay').val()) || 3;
    settings.style = $('#social_chat_style').val() || 'lively';
    settings.customPrompt = $('#social_chat_custom_prompt').val() || '';

    Object.assign(extension_settings[MODULE_NAME], settings);
    saveMetadataDebounced();
}

const saveSettingsDebounced = debounce(() => saveSettings(), 500);

function setupEventListeners() {
    $('#social_chat_enabled').on('change', function() {
        settings.enabled = $(this).prop('checked');
        saveSettings();
        updateToggleState();
        updateStatus();
        if (settings.enabled) {
            startTimer();
        } else {
            stopTimer();
        }
    });

    $('#social_chat_interval').on('input', function() {
        saveSettingsDebounced();
        if (settings.enabled) {
            restartTimer();
        }
    });

    $('#social_chat_max_messages').on('input', saveSettingsDebounced);
    $('#social_chat_delay').on('input', saveSettingsDebounced);
    $('#social_chat_max_length').on('input', saveSettingsDebounced);
    $('#social_chat_style').on('change', saveSettingsDebounced);
    $('#social_chat_custom_prompt').on('input', saveSettingsDebounced);

    $('#social_chat_test').on('click', async () => {
        if (!settings.enabled) {
            await sendSocialMessages(true);
        } else {
            await sendSocialMessages();
        }
    });
}

function startTimer() {
    if (timerId) {
        clearInterval(timerId);
    }
    
    const intervalMs = settings.interval * 60 * 1000;
    timerId = setInterval(async () => {
        if (!isGenerating() && !isSending) {
            await sendSocialMessages();
        }
    }, intervalMs);

    console.log(`[Social Chat] Timer started. Interval: ${settings.interval} minutes`);
}

function stopTimer() {
    if (timerId) {
        clearInterval(timerId);
        timerId = null;
        console.log('[Social Chat] Timer stopped');
    }
}

function restartTimer() {
    if (settings.enabled) {
        stopTimer();
        startTimer();
    }
}

function getLastUserMessage() {
    const context = getContext();
    const chatHistory = context.chat;
    
    for (let i = chatHistory.length - 1; i >= 0; i--) {
        const msg = chatHistory[i];
        if (msg && msg.is_user && msg.mes) {
            return msg.mes;
        }
    }
    return '';
}

function buildPrompt() {
    const context = getContext();
    const character = characters[context.characterId];
    const characterName = character ? character.name : 'AI';
    const userName = name1 || 'User';
    const styleInstruction = stylePrompts[settings.style] || stylePrompts.lively;
    
    let prompt = `你正在和${userName}进行一个轻松有趣的社交聊天。`;

    if (character && character.data && character.data.description) {
        prompt += `\n\n角色设定：${character.data.description}`;
    }

    if (character && character.data && character.data.personality) {
        prompt += `\n\n性格特点：${character.data.personality}`;
    }

    prompt += `\n\n聊天要求：
1. 消息要短小精悍，每条不超过${settings.maxLength}个字符
2. ${styleInstruction}
3. 不要一次说太长的话，保持对话的轻快感
4. 可以表达情感，使用emoji（如果角色设定允许）
5. 保持角色一致性`;

    if (settings.customPrompt) {
        prompt += `\n\n额外要求：${settings.customPrompt}`;
    }

    const lastUserMsg = getLastUserMessage();
    if (lastUserMsg) {
        prompt += `\n\n最近的对话：\n${userName}：${lastUserMsg}`;
    }

    prompt += `\n\n请用${characterName}的身份，生成一条简短自然的回复消息。`;

    return prompt;
}

async function generateShortMessage() {
    const prompt = buildPrompt();
    
    try {
        const result = await generateQuietPrompt({
            quietPrompt: prompt,
            quietToLoud: false,
            responseLength: Math.ceil(settings.maxLength * 1.5),
            trimToSentence: true,
        });

        let message = result.trim();
        
        if (message.length > settings.maxLength) {
            const truncated = message.substring(0, settings.maxLength);
            const lastPunctuation = Math.max(
                truncated.lastIndexOf('。'),
                truncated.lastIndexOf('！'),
                truncated.lastIndexOf('？'),
                truncated.lastIndexOf('，'),
                truncated.lastIndexOf('.')
            );
            
            if (lastPunctuation > settings.maxLength * 0.5) {
                message = truncated.substring(0, lastPunctuation + 1);
            } else {
                message = truncated.trim();
            }
        }

        return message;
    } catch (error) {
        console.error('[Social Chat] Error generating message:', error);
        return null;
    }
}

async function addMessageToChat(message) {
    const context = getContext();
    
    if (!message || !message.trim()) {
        return false;
    }

    const newMessage = {
        name: name2,
        is_user: false,
        mes: message.trim(),
        send_date: new Date().toISOString(),
        extra: {
            is_social_chat: true,
        },
    };

    chat.push(newMessage);
    await saveChatConditional();

    const chatId = chat.length - 1;
    await eventSource.emit(event_types.MESSAGE_SENT, chatId);
    await eventSource.emit(event_types.CHARACTER_MESSAGE_RENDERED, chatId);

    return true;
}

async function sendSocialMessages(forceSingle = false) {
    const context = getContext();
    
    if (!context.characterId && !context.groupId) {
        console.log('[Social Chat] No character or group selected');
        return;
    }

    if (isGenerating()) {
        console.log('[Social Chat] Generation in progress, skipping');
        return;
    }

    if (isSending) {
        console.log('[Social Chat] Already sending messages');
        return;
    }

    isSending = true;
    updateStatus();

    const numMessages = forceSingle ? 1 : settings.maxMessages;
    const delayMs = settings.delay * 1000;

    console.log(`[Social Chat] Starting to send ${numMessages} message(s)`);

    try {
        for (let i = 0; i < numMessages; i++) {
            if (isGenerating()) {
                console.log('[Social Chat] Generation started, stopping message generation');
                break;
            }

            const message = await generateShortMessage();
            
            if (message) {
                await addMessageToChat(message);
                console.log(`[Social Chat] Message ${i + 1}/${numMessages} sent: "${message.substring(0, 50)}..."`);
            } else {
                console.log(`[Social Chat] Failed to generate message ${i + 1}`);
            }

            if (i < numMessages - 1 && !forceSingle) {
                await new Promise(resolve => setTimeout(resolve, delayMs));
            }
        }
    } catch (error) {
        console.error('[Social Chat] Error in sendSocialMessages:', error);
    } finally {
        isSending = false;
        updateStatus();
    }
}

async function init() {
    console.log('[Social Chat] Initializing...');

    addLocaleData(getCurrentLocale(), i18nData);

    await renderExtensionTemplateAsync('social-chat', 'settings');

    const container = $('#social-chat-settings');
    if (container.length) {
        container.addClass('enabled');
    }

    loadSettings();
    setupEventListeners();

    if (settings.enabled) {
        startTimer();
    }

    console.log('[Social Chat] Initialized successfully');
}

export { init };
