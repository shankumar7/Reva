import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator, Animated as RNAnimated, FlatList, Image, Keyboard, KeyboardAvoidingView, Linking, Modal, PanResponder, Pressable, Text, TextInput, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  Easing, FadeIn, FadeInDown, FadeOut, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming,
} from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { RecordingPresets, createAudioPlayer, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, type AudioPlayer } from 'expo-audio';
import { Body, Button, Clay, ClayPress, H1, Label, Switch } from '../ui/Clay';
import { Icon } from '../ui/Icon';
import { Backdrop } from '../ui/Backdrop';
import { fonts, useTheme } from '../theme';
import { contrast, luminance } from '../colors';
import Svg, { Path } from 'react-native-svg';
import { whileSystemUi } from '../core/lockGuard';
import { useBackHandler } from '../core/backStack';
import { Enter, EASE } from '../ui/motion';
import { session } from '../core/session';
import { dataUri } from '../core/images';
import type { Msg } from '../core/db';
import { ImageViewer } from './ImageViewer';
import { AlbumSheet } from './Albums';
import { PACKS, stickerById, stickerIndex } from '../core/stickers';
import { mix } from '../colors';
import { PartnerSheet } from './PartnerSheet';

const REACTIONS = ['❤️', '😂', '😮', '😢', '👍', '🔥'];
const useChat = () => useSyncExternalStore(session.subscribe, session.getState);

type Item = { t: 'day'; id: string; label: string } | { t: 'msg'; id: string; m: Msg; first: boolean; last: boolean };

function dayLabel(ts: number) {
  const d = new Date(ts), now = new Date();
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, now)) return 'Today';
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (same(d, y)) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
}

function buildItems(messages: Msg[]): Item[] {
  const now = Date.now();
  const list = messages.filter((m) => !(m.exp > 0 && m.exp <= now));
  const out: Item[] = [];
  list.forEach((m, i) => {
    const prev = list[i - 1], next = list[i + 1];
    if (!prev || new Date(prev.ts).toDateString() !== new Date(m.ts).toDateString()) out.push({ t: 'day', id: 'd' + m.ts, label: dayLabel(m.ts) });
    const first = !prev || prev.mine !== m.mine || m.ts - prev.ts > 5 * 60_000 || new Date(prev.ts).toDateString() !== new Date(m.ts).toDateString();
    const last = !next || next.mine !== m.mine || next.ts - m.ts > 5 * 60_000 || new Date(next.ts).toDateString() !== new Date(m.ts).toDateString();
    out.push({ t: 'msg', id: m.id, m, first, last });
  });
  return out;
}

export function Chat({ nickname, ttlSeconds, since, onRename, onSettings, onNotes, onStarred, onImport, onDays, onPhotos, initialSheet }: {
  nickname: string; ttlSeconds: number; since?: string; onRename: (name: string) => void; onSettings: () => void; onNotes: () => void; onStarred: () => void; onImport: () => void; onDays: () => void; onPhotos: () => void; initialSheet?: 'stickers';
}) {
  const t = useTheme();
  const ins = useSafeAreaInsets();
  const chat = useChat();
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<Msg | null>(null);
  const inputRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const startReply = (m: Msg) => { setReplyTo(m); setEditing(null); setTimeout(() => inputRef.current?.focus(), 60); };
  const [editing, setEditing] = useState<Msg | null>(null);
  const [menu, setMenu] = useState<Msg | null>(null);
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Msg[]>([]); // newest first
  const [match, setMatch] = useState(0); // which of the matches is shown
  const [attach, setAttach] = useState(false);
  const [once, setOnce] = useState(false);
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState('');
  const [viewer, setViewer] = useState<Msg | null>(null);
  const [more, setMore] = useState(false);
  const [partner, setPartner] = useState(false);
  const [stickers, setStickers] = useState(initialSheet === 'stickers');
  const [albumFor, setAlbumFor] = useState<string | null>(null);
  const recorder = useAudioRecorder(RecordingPresets.LOW_QUALITY);
  const [recStart, setRecStart] = useState<number | null>(null);
  const [recSecs, setRecSecs] = useState(0);
  const [clock, tickNow] = useState(0);
  const listRef = useRef<FlatList<Item>>(null);
  const [showJump, setShowJump] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  useEffect(() => {
    session.viewing = true;
    void session.markRead();
    return () => { session.viewing = false; };
  }, []);
  useEffect(() => {
    if (chat.messages.some((m) => !m.mine && !m.seen)) void session.markRead();
  }, [chat.messages]);
  useEffect(() => {
    // a moment after typing stops: find the matches and go to the newest one
    if (!searching) return;
    const tm = setTimeout(() => {
      void session.search(q).then((r) => { setFound([...r].sort((a, b) => b.ts - a.ts)); setMatch(0); });
    }, 250);
    return () => clearTimeout(tm);
  }, [q, searching]);
  useEffect(() => {
    const m = searching ? found[match] : undefined;
    if (m) jumpTo(m.id, true);
    else if (!searching) setFlash(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found, match, searching]);
  useEffect(() => {
    // hide disappearing messages right when their time is up
    const iv = setInterval(() => tickNow((n) => n + 1), 15_000);
    return () => clearInterval(iv);
  }, []);

  // back button: close search, then cancel a reply or an edit
  const closeSearch = () => { setSearching(false); setQ(''); setFound([]); setFlash(null); };
  useBackHandler(searching, closeSearch, 1);
  useBackHandler(!!(replyTo || editing), () => { if (editing) setText(''); setReplyTo(null); setEditing(null); }, 2);

  const byId = useMemo(() => new Map(chat.messages.map((m) => [m.id, m])), [chat.messages]);
  // search keeps the whole chat on screen and steps through the matches inside it
  const data: Item[] = useMemo(
    () => buildItems(chat.messages).reverse(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chat.messages, clock],
  );
  const pinned = useMemo(() => [...chat.messages].reverse().find((m) => m.pinned && !m.deleted), [chat.messages]);

  // with the keyboard up the composer sits right on it; with it down it clears the phone's bottom bar
  const [kb, setKb] = useState(false);
  useEffect(() => {
    const a = Keyboard.addListener('keyboardDidShow', () => setKb(true));
    const b = Keyboard.addListener('keyboardDidHide', () => setKb(false));
    return () => { a.remove(); b.remove(); };
  }, []);
  const bottomPad = kb ? 8 : ins.bottom + 10;

  useEffect(() => {
    if (recStart === null) return;
    const iv = setInterval(() => {
      const secs = Math.floor((Date.now() - recStart) / 1000);
      setRecSecs(secs);
      if (secs >= 120) void stopRec(true); // voice notes are at most 2 minutes
    }, 250);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recStart]);

  async function startRec() {
    setErr('');
    try {
      const perm = await whileSystemUi(() => requestRecordingPermissionsAsync());
      if (!perm.granted) return setErr('The microphone is not allowed. You can allow it in Android settings.');
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      setRecSecs(0); setRecStart(Date.now());
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    } catch (e) {
      setErr('Could not start recording: ' + (e instanceof Error ? e.message : String(e)));
    }
  }

  async function stopRec(sendIt: boolean) {
    const started = recStart;
    setRecStart(null);
    try {
      await recorder.stop();
      await setAudioModeAsync({ allowsRecording: false });
      const uri = recorder.uri;
      const secs = started ? (Date.now() - started) / 1000 : 0;
      if (uri && sendIt && secs >= 1) await session.sendVoice(uri, secs, replyTo?.id), setReplyTo(null);
      if (uri) await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
    } catch (e) {
      setErr('Voice note failed: ' + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** Scroll to a message (tapping a quote) and light it up for a moment. */
  /** stay: keep it lit (the current search match) instead of a short flash. */
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpTries = useRef(0);
  function jumpTo(id: string, stay = false) {
    const i = data.findIndex((it) => it.t === 'msg' && it.id === id);
    if (i < 0) return;
    jumpTries.current = 0;
    listRef.current?.scrollToIndex({ index: i, animated: false, viewPosition: 0.5 });
    setFlash(id);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = stay ? null : setTimeout(() => setFlash(null), 1400);
  }

  function send() {
    if (!text.trim()) return;
    if (!chat.ready) return setErr('Still starting up. Your message is kept; try again in a moment.');
    setErr('');
    if (editing) void session.editMine(editing.id, text);
    else void session.sendText(text, replyTo?.id);
    setText(''); setReplyTo(null); setEditing(null);
    session.typing(false);
  }

  async function pick(source: 'gallery' | 'camera') {
    setAttach(false); setErr('');
    try {
      let r: ImagePicker.ImagePickerResult;
      if (source === 'camera') {
        const perm = await whileSystemUi(() => ImagePicker.requestCameraPermissionsAsync());
        if (!perm.granted) return setErr('The camera is not allowed. You can allow it in Android settings.');
        r = await whileSystemUi(() => ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1 }));
      } else {
        r = await whileSystemUi(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 }));
      }
      if (r.canceled || !r.assets[0]) return;
      setSending(true);
      await session.sendImage({ uri: r.assets[0].uri, width: r.assets[0].width }, once, replyTo?.id);
      setReplyTo(null); setOnce(false);
    } catch (e) {
      setErr('Could not send the picture: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setSending(false);
    }
  }

  // the same functions on every render, so a message bubble only redraws when that message changes
  const latest = useRef({ startReply, setMenu, setViewer, jumpTo });
  latest.current = { startReply, setMenu, setViewer, jumpTo };
  const actions = useMemo<BubbleActions>(() => ({
    reply: (m) => latest.current.startReply(m),
    menu: (m) => latest.current.setMenu(m),
    open: (m) => latest.current.setViewer(m),
    quote: (id) => latest.current.jumpTo(id),
  }), []);
  const renderItem = React.useCallback(({ item }: { item: Item }) =>
    item.t === 'day' ? <DayChip label={item.label} /> : (
      <BubbleRow m={item.m} first={item.first} last={item.last} flash={flash === item.id}
        quoted={item.m.replyTo ? byId.get(item.m.replyTo) : undefined} actions={actions} />
    ), [flash, byId, actions]);

  const connected = chat.status === 'online';
  const status = chat.peerTyping ? '' : !connected ? (chat.status === 'connecting' ? 'connecting…' : 'offline') : chat.peerOnline ? 'online' : 'last seen recently';
  const initial = (nickname.trim()[0] ?? 'U').toUpperCase();
  const statusColor = chat.peerOnline && connected ? t.good : t.textDim;

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: t.bg }}>
      <Backdrop />
      <View style={{ paddingTop: ins.top + 8, paddingHorizontal: 18, paddingBottom: 10, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        {/* her picture and name open her panel */}
        <Pressable onPress={() => setPartner(true)} accessibilityLabel={`About ${nickname}`} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <View>
            <Clay radius={24} color={t.accent} style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: t.onAccent, fontFamily: fonts.display, fontSize: 24 }}>{initial}</Text>
            </Clay>
            <View style={{ position: 'absolute', right: -1, bottom: -1, width: 14, height: 14, borderRadius: 7, backgroundColor: statusColor, borderWidth: 2.5, borderColor: t.bg }} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <H1 style={{ fontSize: 30, lineHeight: 34 }}><Text numberOfLines={1}>{nickname}</Text></H1>
            {chat.peerTyping ? <TypingDots /> : (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Label style={{ color: statusColor, flexShrink: 1 }}><Text numberOfLines={1}>{status}</Text></Label>
                {ttlSeconds > 0 && <Icon name="timer" size={12} color={t.textDim} />}
              </View>
            )}
          </View>
        </Pressable>
        <IconBtn icon="phone" label="Call" onPress={() => void session.call.start()} />
        <IconBtn icon="more" label="More" onPress={() => setMore(true)} />
      </View>

      {searching && (
        <Animated.View entering={FadeInDown.duration(180)} style={{ paddingHorizontal: 18, paddingBottom: 8 }}>
          <Clay radius={18} style={{ paddingLeft: 16, paddingRight: 6, flexDirection: 'row', alignItems: 'center', gap: 2 }}>
            <TextInput autoFocus value={q} onChangeText={setQ} placeholder="Search messages" placeholderTextColor={t.textDim} returnKeyType="search"
              onSubmitEditing={() => { if (found.length > 1) setMatch((n) => (n + 1) % found.length); }}
              style={{ flex: 1, minWidth: 0, width: 0, paddingVertical: 12, color: t.text, fontFamily: fonts.body, fontSize: 16 }} />
            {q.trim().length > 0 && (
              <Text style={{ color: t.textDim, fontFamily: fonts.medium, fontSize: 12, marginRight: 4 }}>
                {found.length ? `${match + 1} of ${found.length}` : 'No matches'}
              </Text>
            )}
            {/* up = older match, down = newer match */}
            <Pressable disabled={match >= found.length - 1} onPress={() => setMatch((n) => n + 1)} hitSlop={6} accessibilityLabel="Older match"
              style={{ width: 36, height: 40, alignItems: 'center', justifyContent: 'center', opacity: match >= found.length - 1 ? 0.3 : 1, transform: [{ rotate: '180deg' }] }}>
              <Icon name="down" size={20} color={t.text} />
            </Pressable>
            <Pressable disabled={match <= 0} onPress={() => setMatch((n) => n - 1)} hitSlop={6} accessibilityLabel="Newer match"
              style={{ width: 36, height: 40, alignItems: 'center', justifyContent: 'center', opacity: match <= 0 ? 0.3 : 1 }}>
              <Icon name="down" size={20} color={t.text} />
            </Pressable>
            <Pressable onPress={closeSearch} hitSlop={6} accessibilityLabel="Close search" style={{ width: 36, height: 40, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="x" size={18} color={t.textDim} />
            </Pressable>
          </Clay>
        </Animated.View>
      )}

      {pinned && !searching && (
        <Animated.View entering={FadeInDown.duration(180)} exiting={FadeOut} style={{ marginHorizontal: 18, marginBottom: 8 }}>
          <Clay radius={16} style={{ paddingVertical: 8, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Icon name="pin" size={16} color={t.accent} />
            <Text numberOfLines={1} style={{ flex: 1, color: t.text, fontFamily: fonts.medium, fontSize: 13 }}>{pinned.kind === 'img' ? 'Photo' : pinned.kind === 'aud' ? 'Voice note' : pinned.kind === 'stk' ? 'Sticker' : pinned.text}</Text>
            <Pressable hitSlop={10} onPress={() => void session.pinMessage(pinned.id, false)}><Icon name="x" size={16} color={t.textDim} /></Pressable>
          </Clay>
        </Animated.View>
      )}

      {chat.authFailed && (
        <Animated.View entering={FadeIn} style={{ marginHorizontal: 18, marginBottom: 8 }}>
          <Clay radius={14} color={t.danger} style={{ paddingVertical: 10, paddingHorizontal: 14 }}>
            <Text style={{ color: '#FFFFFF', fontFamily: fonts.bold, fontSize: 13 }}>The server does not know this phone any more. Open More, then Settings, then "Pair with the server again".</Text>
          </Clay>
        </Animated.View>
      )}

      {(!connected || chat.pending > 0) && (
        <Animated.View entering={FadeIn} exiting={FadeOut} style={{ marginHorizontal: 18, marginBottom: 8 }}>
          <Clay radius={14} style={{ paddingVertical: 8, paddingHorizontal: 14 }}>
            <Text style={{ color: t.textDim, fontFamily: fonts.medium, fontSize: 12 }}>
              {!connected ? 'No connection. ' : ''}{chat.pending > 0 ? `${chat.pending} waiting to send.` : 'Reconnecting…'}
            </Text>
          </Clay>
        </Animated.View>
      )}

      {/* the list, with the jump-down button sitting just above the message box */}
      <View style={{ flex: 1 }}>
      {data.length === 0 && !searching ? (
        <EmptyState nickname={nickname} onPick={(s) => { if (chat.ready) void session.sendText(s); else setErr('Still starting up. Try again in a moment.'); }} />
      ) : (
        <FlatList
          ref={listRef}
          data={data}
          inverted
          keyExtractor={(i) => i.id}
          contentContainerStyle={{ paddingHorizontal: 14, paddingVertical: 10 }}
          keyboardShouldPersistTaps="handled"
          onScroll={(e) => setShowJump(e.nativeEvent.contentOffset.y > 420)}
          scrollEventThrottle={80}
          onScrollToIndexFailed={(info) => {
            // far away and not drawn yet: jump close at once, then land on it as soon as it has been drawn (no animation)
            listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
            if (jumpTries.current++ < 6) requestAnimationFrame(() => listRef.current?.scrollToIndex({ index: info.index, animated: false, viewPosition: 0.5 }));
          }}
          // draw a little more ahead, in bigger batches, and drop off-screen rows from memory (Android)
          initialNumToRender={18}
          maxToRenderPerBatch={24}
          updateCellsBatchingPeriod={30}
          windowSize={15}
          removeClippedSubviews
          ListHeaderComponent={chat.peerTyping ? <TypingBubble /> : undefined}
          extraData={flash}
          renderItem={renderItem}
        />
      )}

      {showJump && (
        <Animated.View entering={FadeIn.duration(160)} exiting={FadeOut.duration(120)} style={{ position: 'absolute', right: 18, bottom: 12 }}>
          <ClayPress onPress={() => listRef.current?.scrollToOffset({ offset: 0, animated: true })} radius={20} style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }} label="Jump to the latest message">
            <Icon name="down" size={20} color={t.accent} />
          </ClayPress>
        </Animated.View>
      )}
      </View>

      {err ? <Text style={{ color: t.danger, fontFamily: fonts.medium, marginHorizontal: 18, marginBottom: 6 }}>{err}</Text> : null}
      {(replyTo || editing) && (
        <Animated.View entering={FadeInDown.duration(160)} style={{ marginHorizontal: 16, marginBottom: 6 }}>
          <Clay radius={18} style={{ paddingVertical: 8, paddingRight: 10, paddingLeft: 0, flexDirection: 'row', alignItems: 'center', overflow: 'hidden' }}>
            <View style={{ width: 4, alignSelf: 'stretch', backgroundColor: t.accent, borderRadius: 2, marginLeft: 10, marginRight: 10 }} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.accent, fontFamily: fonts.bold, fontSize: 12 }}>{editing ? 'Editing your message' : (replyTo!.mine ? 'Replying to yourself' : 'Replying to ' + nickname)}</Text>
              <Text numberOfLines={1} style={{ color: t.text, fontFamily: fonts.body, opacity: 0.85 }}>{(editing ?? replyTo)!.kind === 'img' ? 'Photo' : (editing ?? replyTo)!.kind === 'aud' ? 'Voice note' : (editing ?? replyTo)!.kind === 'stk' ? 'Sticker' : (editing ?? replyTo)!.text}</Text>
            </View>
            <Pressable hitSlop={12} onPress={() => { setReplyTo(null); setEditing(null); if (editing) setText(''); }}><Icon name="x" size={18} color={t.textDim} /></Pressable>
          </Clay>
        </Animated.View>
      )}

      {recStart !== null ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingBottom: bottomPad, paddingTop: 4 }}>
          <ClayPress onPress={() => void stopRec(false)} radius={22} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }} label="Cancel recording">
            <Icon name="trash" size={22} color={t.danger} />
          </ClayPress>
          <Clay radius={26} style={{ flex: 1, paddingHorizontal: 18, paddingVertical: 15, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <RecDot />
            <Text style={{ color: t.text, fontFamily: fonts.bold, fontSize: 16 }}>{Math.floor(recSecs / 60)}:{String(recSecs % 60).padStart(2, '0')}</Text>
            <Text style={{ color: t.textDim, fontFamily: fonts.body, fontSize: 13 }}>Recording…</Text>
          </Clay>
          <ClayPress onPress={() => void stopRec(true)} radius={22} color={t.accent} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }} label="Send voice note">
            <Icon name="send" size={24} color={t.onAccent} />
          </ClayPress>
        </View>
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 10, paddingHorizontal: 16, paddingBottom: bottomPad, paddingTop: 4 }}>
          <Clay radius={24} style={{ flex: 1, paddingLeft: 4, paddingRight: 6, minHeight: 48, flexDirection: 'row', alignItems: 'flex-end' }}>
            {/* add files / stickers, on the left inside the box */}
            <Pressable onPress={() => setAttach(true)} disabled={sending} hitSlop={6} accessibilityLabel="Add a picture, sticker or file" style={{ width: 42, height: 48, alignItems: 'center', justifyContent: 'center' }}>
              {sending ? <ActivityIndicator color={t.accent} /> : <Icon name="plus" size={22} color={t.text} />}
            </Pressable>
            {/* one line is exactly as tall as the box; longer text grows it, then scrolls inside */}
            <TextInput ref={inputRef} value={text} multiline numberOfLines={1} scrollEnabled placeholder="Message" placeholderTextColor={t.textDim}
              onChangeText={(v) => { setText(v); if (v) session.typing(true); }}
              style={{ flex: 1, color: t.text, fontFamily: fonts.body, fontSize: 16, lineHeight: 22, paddingTop: 13, paddingBottom: 13, paddingLeft: 4, minHeight: 48, maxHeight: 150, textAlignVertical: 'center', includeFontPadding: false }} />
            {/* pictures one tap away, like WhatsApp: they step aside while you type */}
            {!text.trim() && !editing && (
              <View style={{ flexDirection: 'row', height: 48, alignItems: 'center' }}>
                <Pressable onPress={() => void pick('gallery')} disabled={sending} hitSlop={6} accessibilityLabel="Photos" style={{ width: 38, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name="image" size={21} color={t.textDim} />
                </Pressable>
                <Pressable onPress={() => void pick('camera')} disabled={sending} hitSlop={6} accessibilityLabel="Camera" style={{ width: 38, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name="camera" size={21} color={t.textDim} />
                </Pressable>
              </View>
            )}
          </Clay>
          <SendMic hasText={!!text.trim()} editing={!!editing} onSend={send} onMic={() => void startRec()} />
        </View>
      )}

      <MoreSheet open={more} onClose={() => setMore(false)} items={[
        { icon: 'search', label: 'Search messages', run: () => { setSearching(true); setQ(''); } },
        { icon: 'heart', label: 'Our days together', run: onDays },
        { icon: 'image', label: 'Photos and albums', run: onPhotos },
        { icon: 'note', label: 'Shared notes', run: onNotes },
        { icon: 'upload', label: 'Import a WhatsApp chat', run: onImport },
        { icon: 'settings', label: 'Settings', run: onSettings },
      ]} />
      <AttachSheet open={attach} once={once} setOnce={setOnce} onClose={() => setAttach(false)} onPick={(s) => void pick(s)} onStickers={() => { setAttach(false); setStickers(true); }} />
      <StickerSheet open={stickers} onClose={() => setStickers(false)} onPick={(sid) => { setStickers(false); if (chat.ready) void session.sendSticker(sid, replyTo?.id); else setErr('Still starting up. Try again in a moment.'); setReplyTo(null); }} />
      <AlbumSheet msgId={albumFor} onClose={() => setAlbumFor(null)} />
      <ActionMenu m={menu} onClose={() => setMenu(null)}
        onReply={(m) => startReply(m)}
        onEdit={(m) => { setEditing(m); setReplyTo(null); setText(m.text); }}
        onAlbum={(id) => setAlbumFor(id)} />
      <ImageViewer id={viewer?.id ?? null} once={!!viewer?.once} mine={!!viewer?.mine} onClose={() => setViewer(null)} />
      <PartnerSheet open={partner} onClose={() => setPartner(false)} nickname={nickname} status={status || 'typing…'} statusColor={statusColor} since={since}
        messages={chat.messages} onRename={onRename} onHeart={() => session.thinkingOfYou()} onJump={(id) => requestAnimationFrame(() => jumpTo(id))}
        onAllStarred={onStarred} onDays={onDays} />
      <Hearts at={chat.hiAt} />
    </KeyboardAvoidingView>
  );
}

function MoreSheet({ open, onClose, items }: { open: boolean; onClose: () => void; items: { icon: React.ComponentProps<typeof Icon>['name']; label: string; run: () => void }[] }) {
  const t = useTheme();
  const ins = useSafeAreaInsets();
  if (!open) return null;
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable onPress={onClose} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' }}>
        <Animated.View entering={FadeInDown.duration(200)} style={{ margin: 12, marginBottom: ins.bottom + 12, gap: 10 }}>
          {items.map((it) => (
            <ClayPress key={it.label} onPress={() => { onClose(); it.run(); }} radius={20} style={{ paddingVertical: 16, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', gap: 14 }} label={it.label}>
              <Icon name={it.icon} size={22} color={t.accent} />
              <Text style={{ color: t.text, fontFamily: fonts.bold, fontSize: 16 }}>{it.label}</Text>
            </ClayPress>
          ))}
        </Animated.View>
      </Pressable>
    </Modal>
  );
}

/** The first thing you see in a new chat: a friendly prompt and a few one-tap openers. */
function EmptyState({ nickname, onPick }: { nickname: string; onPick: (s: string) => void }) {
  const t = useTheme();
  const openers = ['Good morning ☀️', 'Thinking of you 💜', 'Hi you', 'How was your day?'];
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28, gap: 18 }}>
      <Enter>
        <View style={{ width: 120, height: 90 }}>
          <View style={{ position: 'absolute', left: 6, top: 8, width: 74, height: 74, borderRadius: 37, backgroundColor: t.accent, opacity: 0.95 }} />
          <View style={{ position: 'absolute', left: 38, top: 8, width: 74, height: 74, borderRadius: 37, borderWidth: 6, borderColor: t.accent2 }} />
        </View>
      </Enter>
      <Enter delay={120}>
        <H1 style={{ fontSize: 40, lineHeight: 42, textAlign: 'center' }}>Say hello</H1>
      </Enter>
      <Enter delay={200}>
        <Body dim style={{ textAlign: 'center' }}>Everything here is just between you and {nickname}. Start with one tap.</Body>
      </Enter>
      <Enter delay={280} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'center' }}>
        {openers.map((o) => (
          <ClayPress key={o} onPress={() => onPick(o)} radius={18} style={{ paddingVertical: 11, paddingHorizontal: 16 }} label={o}>
            <Text style={{ color: t.text, fontFamily: fonts.medium, fontSize: 14 }}>{o}</Text>
          </ClayPress>
        ))}
      </Enter>
    </View>
  );
}

/** Three bouncing dots in a bubble, at the bottom of the chat, while your partner types. */
function TypingBubble() {
  const t = useTheme();
  const dot = (delay: number) => {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const o = useSharedValue(0.3);
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useEffect(() => { o.value = withDelay(delay, withRepeat(withSequence(withTiming(1, { duration: 350 }), withTiming(0.3, { duration: 350 })), -1)); }, [o]);
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const s = useAnimatedStyle(() => ({ opacity: o.value, transform: [{ translateY: (1 - o.value) * 2 }] }));
    return <Animated.View style={[{ width: 8, height: 8, borderRadius: 4, backgroundColor: t.onTheirs }, s]} />;
  };
  return (
    <Animated.View entering={FadeInDown.duration(180)} exiting={FadeOut.duration(120)} style={{ alignItems: 'flex-start', marginTop: 8 }}>
      <Clay radius={22} color={t.bubbleTheirs} depth={0.55} style={{ paddingHorizontal: 16, paddingVertical: 14, flexDirection: 'row', gap: 5, borderBottomLeftRadius: 6 }}>
        {dot(0)}{dot(160)}{dot(320)}
      </Clay>
    </Animated.View>
  );
}

/** One round button: a microphone while the box is empty, a send arrow once you type. The two icons cross-fade. */
function SendMic({ hasText, editing, onSend, onMic }: { hasText: boolean; editing: boolean; onSend: () => void; onMic: () => void }) {
  const t = useTheme();
  const v = useSharedValue(hasText ? 1 : 0);
  useEffect(() => { v.value = withTiming(hasText ? 1 : 0, { duration: 180, easing: EASE }); }, [hasText, v]);
  const mic = useAnimatedStyle(() => ({ opacity: 1 - v.value, transform: [{ scale: 1 - 0.4 * v.value }, { rotate: `${v.value * -30}deg` }] }));
  const snd = useAnimatedStyle(() => ({ opacity: v.value, transform: [{ scale: 0.6 + 0.4 * v.value }, { rotate: `${(1 - v.value) * 30}deg` }] }));
  return (
    <ClayPress onPress={hasText ? onSend : onMic} radius={22} color={t.accent} style={{ width: 44, height: 44, marginBottom: 2, alignItems: 'center', justifyContent: 'center' }} label={hasText ? 'Send' : 'Record a voice note'}>
      <Animated.View style={[{ position: 'absolute' }, mic]}><Icon name="mic" size={21} color={t.onAccent} /></Animated.View>
      <Animated.View style={[{ position: 'absolute' }, snd]}><Icon name={editing ? 'check' : 'send'} size={21} color={t.onAccent} /></Animated.View>
    </ClayPress>
  );
}

function IconBtn({ icon, onPress, label }: { icon: React.ComponentProps<typeof Icon>['name']; onPress: () => void; label: string }) {
  return (
    <ClayPress onPress={onPress} radius={18} style={{ width: 38, height: 38, alignItems: 'center', justifyContent: 'center' }} label={label}>
      <Icon name={icon} size={18} />
    </ClayPress>
  );
}

function TypingDots() {
  const t = useTheme();
  const dot = (delay: number) => {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const o = useSharedValue(0.3);
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useEffect(() => {
      o.value = withDelay(delay, withRepeat(withSequence(withTiming(1, { duration: 350 }), withTiming(0.3, { duration: 350 })), -1));
    }, [o]);
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const s = useAnimatedStyle(() => ({ opacity: o.value }));
    return <Animated.View style={[{ width: 6, height: 6, borderRadius: 3, backgroundColor: t.good }, s]} />;
  };
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, height: 14 }}>
      {dot(0)}{dot(150)}{dot(300)}
      <Label style={{ color: t.good, marginLeft: 4 }}>typing</Label>
    </View>
  );
}

type BubbleActions = { reply: (m: Msg) => void; menu: (m: Msg) => void; open: (m: Msg) => void; quote: (id: string) => void };

const DayChip = React.memo(function DayChip({ label }: { label: string }) {
  return (
    <View style={{ alignItems: 'center', marginVertical: 10 }}>
      <Clay radius={12} depth={0.4} style={{ paddingHorizontal: 12, paddingVertical: 4 }}><Label>{label}</Label></Clay>
    </View>
  );
});

/** Two versions of a message are the same if every field is (the list is reloaded as new objects). */
function sameMsg(a?: Msg, b?: Msg) {
  if (a === b) return true;
  if (!a || !b) return false;
  for (const k in a) if ((a as any)[k] !== (b as any)[k]) return false;
  return true;
}

const BubbleRow = React.memo(function BubbleRow({ m, first, last, quoted, flash, actions }: {
  m: Msg; first: boolean; last: boolean; quoted?: Msg; flash: boolean; actions: BubbleActions;
}) {
  const onReply = React.useCallback(() => actions.reply(m), [actions, m]);
  const onMenu = React.useCallback(() => actions.menu(m), [actions, m]);
  const onOpen = React.useCallback(() => actions.open(m), [actions, m]);
  const onQuote = React.useCallback(() => { if (m.replyTo) actions.quote(m.replyTo); }, [actions, m]);
  return <Bubble m={m} first={first} last={last} quoted={quoted} flash={flash} onReply={onReply} onMenu={onMenu} onOpen={onOpen} onQuote={onQuote} />;
}, (a, b) => a.first === b.first && a.last === b.last && a.flash === b.flash && a.actions === b.actions && sameMsg(a.m, b.m) && sameMsg(a.quoted, b.quoted));

function Bubble({ m, first, last, quoted, flash, onReply, onMenu, onOpen, onQuote }: {
  m: Msg; first: boolean; last: boolean; quoted?: Msg; flash?: boolean; onReply: () => void; onMenu: () => void; onOpen: () => void; onQuote: () => void;
}) {
  const t = useTheme();
  const x = useRef(new RNAnimated.Value(0)).current;
  const fired = useRef(false);
  const pan = useMemo(
    () => PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => g.dx > 8 && g.dx > Math.abs(g.dy) * 1.5,
      onPanResponderMove: (_, g) => {
        const dx = Math.max(0, Math.min(g.dx * 0.8, 64)); // follows your finger, a little softer
        x.setValue(dx);
        if (dx > 42 && !fired.current) { fired.current = true; Haptics.selectionAsync().catch(() => {}); }
      },
      onPanResponderRelease: () => {
        if (fired.current) onReply();
        fired.current = false;
        RNAnimated.spring(x, { toValue: 0, useNativeDriver: true, speed: 24, bounciness: 6 }).start();
      },
      onPanResponderTerminate: () => { fired.current = false; RNAnimated.spring(x, { toValue: 0, useNativeDriver: true }).start(); },
    }),
    [onReply, x],
  );

  const mine = m.mine;
  const isStk = m.kind === 'stk';
  const stk = isStk ? stickerById(m.text) : undefined;
  const bg = isStk ? stickerTint(t, m.text) : mine ? t.bubbleMine : t.bubbleTheirs;
  const fg = isStk ? t.text : mine ? t.onMine : t.onTheirs;
  const time = new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const isImg = m.kind === 'img';
  const ratio = m.w && m.h ? m.w / m.h : 1;
  const iw = ratio >= 1 ? 240 : Math.max(150, 240 * ratio), ih = Math.min(320, iw / ratio);

  const tail = mine ? { borderBottomRightRadius: last ? 6 : 22, borderTopRightRadius: first ? 22 : 8 } : { borderBottomLeftRadius: last ? 6 : 22, borderTopLeftRadius: first ? 22 : 8 };

  const imageBody = () => {
    if (m.once) {
      const label = m.viewed ? 'Opened' : mine ? 'View-once photo sent' : 'Photo · view once';
      return (
        <Pressable disabled={m.viewed || mine || m.deleted} onPress={onOpen} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 }}>
          <Icon name="eye" size={22} color={fg} />
          <Text style={{ color: fg, fontFamily: fonts.bold, fontSize: 15 }}>{label}</Text>
        </Pressable>
      );
    }
    if (!m.thumb) return <Text style={{ color: fg, opacity: 0.6, fontFamily: fonts.body }}>Photo not available</Text>;
    return (
      <Pressable onPress={onOpen}>
        <View>
          <Image source={{ uri: dataUri(m.thumb) }} style={{ width: iw, height: ih, borderRadius: 16 }} resizeMode="cover" />
          {/* the time sits on the picture, like a sticker */}
          {!m.text && (
            <View style={{ position: 'absolute', right: 8, bottom: 8, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: 'rgba(0,0,0,0.45)', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 }}>
              <Text style={{ color: '#FFFFFF', fontSize: 10, fontFamily: fonts.medium }}>{time}</Text>
              {mine && <Ticks state={m.state} bg="#262626" fg="#FFFFFF" />}
            </View>
          )}
        </View>
        {m.text ? <Text style={{ color: fg, fontFamily: fonts.body, fontSize: 15, padding: 8, maxWidth: iw }}>{m.text}</Text> : null}
      </Pressable>
    );
  };

  return (
    <Animated.View entering={FadeInDown.duration(200)} style={{ alignItems: mine ? 'flex-end' : 'flex-start', marginTop: first ? 8 : 2 }}>
      <RNAnimated.View pointerEvents="none" style={{ position: 'absolute', left: 10, top: '38%', opacity: x.interpolate({ inputRange: [0, 36], outputRange: [0, 1], extrapolate: 'clamp' }), transform: [{ scale: x.interpolate({ inputRange: [0, 44], outputRange: [0.6, 1.1], extrapolate: 'clamp' }) }] }}>
        <Icon name="reply" size={20} color={t.accent} />
      </RNAnimated.View>
      <RNAnimated.View {...pan.panHandlers} style={{ transform: [{ translateX: x }], maxWidth: '84%' }}>
        <Pressable onLongPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}); if (!m.deleted) onMenu(); }} delayLongPress={280}>
          <Clay radius={22} color={bg} depth={0.55} style={[{ paddingHorizontal: isImg && !m.once && !m.deleted ? 6 : 14, paddingVertical: isImg && !m.once && !m.deleted ? 6 : 9 }, tail, flash ? { borderWidth: 2, borderColor: t.accent } : null]}>
            {quoted && !m.deleted && (
              <Pressable onPress={onQuote} style={{ borderLeftWidth: 3, borderLeftColor: fg, paddingLeft: 8, paddingVertical: 4, paddingRight: 8, marginBottom: 6, marginHorizontal: isImg ? 8 : 0, borderRadius: 8, backgroundColor: fg + '1F' }}>
                <Text numberOfLines={2} style={{ color: fg, opacity: 0.85, fontFamily: fonts.body, fontSize: 13 }}>{quoted.deleted ? 'Deleted message' : quoted.kind === 'img' ? 'Photo' : quoted.kind === 'aud' ? 'Voice note' : quoted.kind === 'stk' ? 'Sticker' : quoted.text}</Text>
              </Pressable>
            )}
            {m.deleted ? (
              <Text style={{ color: fg, opacity: 0.6, fontFamily: fonts.body, fontStyle: 'italic', fontSize: 15, paddingRight: 4 }}>Message deleted</Text>
            ) : isStk ? (
              <View style={{ alignItems: 'center', paddingVertical: 8, minWidth: 128 }}>
                <Text style={{ fontSize: 62, lineHeight: 74 }}>{stk?.emoji ?? '❔'}</Text>
                <Text style={{ color: fg, fontFamily: fonts.display, fontSize: 16, textTransform: 'uppercase', letterSpacing: 0.6 }}>{stk?.label ?? 'Sticker'}</Text>
              </View>
            ) : m.kind === 'aud' ? <VoiceBody m={m} color={fg} /> : isImg ? imageBody() : (
              <Linkified text={m.text} color={fg} />
            )}
            {true && (
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 5, marginTop: 2, paddingRight: isImg && !m.once ? 6 : 0 }}>
                {m.edited && !m.deleted && <Text style={{ color: fg, opacity: 0.55, fontSize: 10, fontFamily: fonts.body }}>edited</Text>}
                {m.pinned && !m.deleted && <Icon name="pin" size={10} color={fg} />}
                {m.starred && <Icon name="star" size={10} color={fg} />}
                {m.exp > 0 && <Icon name="timer" size={10} color={fg} />}
                <Text style={{ color: fg, opacity: 0.6, fontSize: 10, fontFamily: fonts.body }}>{time}</Text>
                {mine && !m.deleted && <Ticks state={m.state} bg={bg} fg={fg} />}
              </View>
            )}
          </Clay>
          {(m.rMine || m.rTheirs) && !m.deleted && (
            <Animated.View entering={FadeIn.duration(160)} style={{ position: 'absolute', bottom: -12, [mine ? 'left' : 'right']: 8 }}>
              <Clay radius={12} depth={0.4} style={{ paddingHorizontal: 6, paddingVertical: 1, flexDirection: 'row' }}>
                <Text style={{ fontSize: 13 }}>{[m.rMine, m.rTheirs].filter(Boolean).join('')}</Text>
              </Clay>
            </Animated.View>
          )}
        </Pressable>
      </RNAnimated.View>
      {(m.rMine || m.rTheirs) && <View style={{ height: 10 }} />}
    </Animated.View>
  );
}

/** WhatsApp-style ticks: one grey tick = sent, two grey = delivered, two blue = read. */
const TICK_BLUES = ['#53BDEB', '#2A9BE0', '#1478C8', '#0B5FA5'];
function Ticks({ state, bg, fg }: { state: number; bg: string; fg: string }) {
  const blue = TICK_BLUES.find((c) => contrast(c, bg) >= 3) ?? TICK_BLUES.reduce((best, c) => (contrast(c, bg) > contrast(best, bg) ? c : best));
  const read = state >= 3;
  const color = read ? blue : fg;
  if (state === 0) return <Icon name="timer" size={11} color={fg} />; // still waiting to leave this phone
  return (
    <Svg width={17} height={12} viewBox="0 0 18 12" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" opacity={read ? 1 : 0.7}>
      {state === 1 ? <Path d="M2 6.5l3.6 3.6L12 2" /> : (<><Path d="M1.5 6.5l3.6 3.6L11 2.5" /><Path d="M7.4 9.9l.9.9L15.8 2.4" /></>)}
    </Svg>
  );
}

/** Message text where web links can be tapped. */
function Linkified({ text, color }: { text: string; color: string }) {
  const parts = text.split(/(https?:\/\/[^\s]+)/g);
  return (
    <Text style={{ color, fontFamily: fonts.body, fontSize: 16, lineHeight: 22 }}>
      {parts.map((p, i) =>
        /^https?:\/\//.test(p) ? (
          <Text key={i} onPress={() => void Linking.openURL(p).catch(() => {})} style={{ textDecorationLine: 'underline', fontFamily: fonts.medium }}>{p}</Text>
        ) : (
          p
        ),
      )}
    </Text>
  );
}

function RecDot() {
  const o = useSharedValue(1);
  useEffect(() => { o.value = withRepeat(withSequence(withTiming(0.2, { duration: 500 }), withTiming(1, { duration: 500 })), -1); }, [o]);
  const st = useAnimatedStyle(() => ({ opacity: o.value }));
  return <Animated.View style={[{ width: 10, height: 10, borderRadius: 5, backgroundColor: '#E5484D' }, st]} />;
}

let currentPlayer: { player: AudioPlayer; stop: () => void } | null = null;

/** Play button, bar and length for a voice note. Decrypts to a temporary file only while playing. */
function VoiceBody({ m, color }: { m: Msg; color: string }) {
  const t = useTheme();
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [loading, setLoading] = useState(false);
  const stopRef = useRef<() => void>(() => {});
  useEffect(() => () => stopRef.current(), []);

  async function toggle() {
    if (playing) { stopRef.current(); return; }
    currentPlayer?.stop();
    setLoading(true);
    let tmp = '';
    try {
      const b64 = await session.imageData(m.id);
      if (!b64) return;
      tmp = (FileSystem.cacheDirectory ?? '') + 'v-' + m.id + '.m4a';
      await FileSystem.writeAsStringAsync(tmp, b64, { encoding: FileSystem.EncodingType.Base64 });
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
      const player = createAudioPlayer({ uri: tmp });
      let iv: ReturnType<typeof setInterval> | null = null;
      const stop = () => {
        if (iv) clearInterval(iv);
        try { player.pause(); player.remove(); } catch { /* already released */ }
        FileSystem.deleteAsync(tmp, { idempotent: true }).catch(() => {});
        setPlaying(false); setPos(0);
        if (currentPlayer?.player === player) currentPlayer = null;
      };
      stopRef.current = stop;
      currentPlayer = { player, stop };
      player.play();
      setPlaying(true);
      iv = setInterval(() => {
        setPos(player.currentTime ?? 0);
        if (!player.playing && (player.currentTime ?? 0) > 0.2 && (player.currentTime ?? 0) >= (player.duration || m.w) - 0.3) stop();
      }, 200);
    } catch {
      if (tmp) FileSystem.deleteAsync(tmp, { idempotent: true }).catch(() => {});
    } finally {
      setLoading(false);
    }
  }

  // a stable wave shape for each voice note (the same note always looks the same)
  const bars = useMemo(() => {
    let seed = 7;
    for (let i = 0; i < m.id.length; i++) seed = (seed * 31 + m.id.charCodeAt(i)) % 2147483647;
    return Array.from({ length: 24 }, (_, i) => {
      seed = (seed * 48271) % 2147483647;
      const r = (seed % 1000) / 1000;
      return 6 + Math.round(r * 16 * (0.55 + 0.45 * Math.sin((i / 24) * Math.PI)));
    });
  }, [m.id]);
  const total = Math.max(1, m.w);
  const pct = Math.min(1, pos / total);
  const label = playing ? Math.floor(pos) : total;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 190, paddingVertical: 2 }}>
      <Pressable onPress={() => void toggle()} hitSlop={8} style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: color, opacity: 0.9, alignItems: 'center', justifyContent: 'center' }}>
        {loading ? <ActivityIndicator size="small" color={t.bg} /> : <Icon name={playing ? 'stop' : 'play'} size={16} color={t.bg} />}
      </Pressable>
      <View style={{ flex: 1, height: 26, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        {bars.map((h, i) => (
          <View key={i} style={{ width: 3, height: h, borderRadius: 2, backgroundColor: color, opacity: i / bars.length < pct ? 1 : 0.35 }} />
        ))}
      </View>
      <Text style={{ color, fontFamily: fonts.medium, fontSize: 12, width: 34, textAlign: 'right' }}>{Math.floor(label / 60)}:{String(label % 60).padStart(2, '0')}</Text>
    </View>
  );
}

/** The tint of a sticker card, taken from the current theme so it always fits. */
function stickerTint(t: ReturnType<typeof useTheme>, sid: string) {
  const c = [t.accent, t.accent2, t.good, t.danger][Math.max(0, stickerIndex(sid)) % 4];
  return mix(t.surface, c, t.dark ? 0.34 : 0.3);
}

function StickerSheet({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (sid: string) => void }) {
  const t = useTheme();
  const ins = useSafeAreaInsets();
  const [pack, setPack] = useState(0);
  if (!open) return null;
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable onPress={onClose} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
        <Animated.View entering={FadeInDown.duration(200)}>
          <Pressable>
            <Clay radius={30} style={{ margin: 12, marginBottom: ins.bottom + 12, padding: 16, gap: 12 }}>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {PACKS.map((p, i) => (
                  <ClayPress key={p.name} onPress={() => setPack(i)} radius={14} color={pack === i ? t.accent : undefined} style={{ paddingVertical: 8, paddingHorizontal: 14 }} label={p.name}>
                    <Text style={{ color: pack === i ? t.onAccent : t.text, fontFamily: fonts.bold, fontSize: 13 }}>{p.name}</Text>
                  </ClayPress>
                ))}
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                {PACKS[pack].stickers.map((s) => (
                  <ClayPress key={s.id} onPress={() => onPick(s.id)} radius={20} color={stickerTint(t, s.id)} depth={0.6} style={{ width: '22.5%', paddingVertical: 10, alignItems: 'center' }} label={s.label}>
                    <Text style={{ fontSize: 32 }}>{s.emoji}</Text>
                    <Text numberOfLines={1} style={{ color: t.text, fontFamily: fonts.medium, fontSize: 9, marginTop: 4 }}>{s.label}</Text>
                  </ClayPress>
                ))}
              </View>
            </Clay>
          </Pressable>
        </Animated.View>
      </Pressable>
    </Modal>
  );
}

function AttachSheet({ open, once, setOnce, onClose, onPick, onStickers }: { open: boolean; once: boolean; setOnce: (v: boolean) => void; onClose: () => void; onPick: (s: 'gallery' | 'camera') => void; onStickers: () => void }) {
  const t = useTheme();
  const ins = useSafeAreaInsets();
  if (!open) return null;
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable onPress={onClose} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
        <Animated.View entering={FadeInDown.duration(200)}>
          <Pressable>
            <Clay radius={30} style={{ margin: 12, marginBottom: ins.bottom + 12, padding: 18, gap: 14 }}>
              <Label>Send a picture</Label>
              <View style={{ flexDirection: 'row', gap: 12 }}>
                <ClayPress onPress={() => onPick('gallery')} radius={22} color={t.accent} style={{ flex: 1, paddingVertical: 18, alignItems: 'center', gap: 6 }} label="From gallery">
                  <Icon name="image" size={26} color={t.onAccent} />
                  <Text style={{ color: t.onAccent, fontFamily: fonts.bold }}>Gallery</Text>
                </ClayPress>
                <ClayPress onPress={() => onPick('camera')} radius={22} color={t.accent2} style={{ flex: 1, paddingVertical: 18, alignItems: 'center', gap: 6 }} label="Take a photo">
                  <Icon name="camera" size={26} color={t.dark ? '#1c1730' : '#FFFFFF'} />
                  <Text style={{ color: t.dark ? '#1c1730' : '#FFFFFF', fontFamily: fonts.bold }}>Camera</Text>
                </ClayPress>
              </View>
              <ClayPress onPress={onStickers} radius={22} style={{ paddingVertical: 14, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', gap: 12 }} label="Stickers">
                <Text style={{ fontSize: 24 }}>🥰</Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: t.text, fontFamily: fonts.bold, fontSize: 16 }}>Stickers</Text>
                  <Text style={{ color: t.textDim, fontFamily: fonts.body, fontSize: 12 }}>40 little ways to say it</Text>
                </View>
                <Icon name="plus" size={18} color={t.textDim} />
              </ClayPress>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <Icon name="eye" size={20} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: t.text, fontFamily: fonts.bold }}>View once</Text>
                  <Text style={{ color: t.textDim, fontFamily: fonts.body, fontSize: 12 }}>Disappears after your partner opens it.</Text>
                </View>
                <Switch value={once} onChange={setOnce} />
              </View>
              <Text style={{ color: t.textDim, fontFamily: fonts.body, fontSize: 12 }}>Pictures are shrunk, stripped of location, and encrypted before they leave your phone.</Text>
            </Clay>
          </Pressable>
        </Animated.View>
      </Pressable>
    </Modal>
  );
}

function ActionMenu({ m, onClose, onReply, onEdit, onAlbum }: { m: Msg | null; onClose: () => void; onReply: (m: Msg) => void; onEdit: (m: Msg) => void; onAlbum: (id: string) => void }) {
  const t = useTheme();
  if (!m) return null;
  const row = (label: string, icon: React.ComponentProps<typeof Icon>['name'], run: () => void, danger?: boolean) => (
    <ClayPress key={label} onPress={() => { onClose(); run(); }} radius={18} style={{ paddingVertical: 14, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', gap: 12 }} label={label}>
      <Icon name={icon} size={20} color={danger ? t.danger : t.text} />
      <Text style={{ color: danger ? t.danger : t.text, fontFamily: fonts.bold, fontSize: 16 }}>{label}</Text>
    </ClayPress>
  );
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable onPress={onClose} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 28 }}>
        <Animated.View entering={FadeInDown.duration(180)} style={{ gap: 12 }}>
          <Clay radius={22} color={m.mine ? t.bubbleMine : t.bubbleTheirs} depth={0.6} style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
            <Text numberOfLines={3} style={{ color: m.mine ? t.onMine : t.onTheirs, fontFamily: fonts.body, fontSize: 15 }}>
              {m.kind === 'img' ? 'Photo' : m.kind === 'aud' ? 'Voice note · ' + m.w + 's' : m.kind === 'stk' ? 'Sticker' : m.text}
            </Text>
          </Clay>
          <Clay radius={28} style={{ flexDirection: 'row', justifyContent: 'space-around', paddingVertical: 12 }}>
            {REACTIONS.map((e) => (
              <Pressable key={e} hitSlop={6} onPress={() => { onClose(); void session.react(m.id, m.rMine === e ? null : e); }}>
                <Text style={{ fontSize: 28 }}>{e}</Text>
              </Pressable>
            ))}
          </Clay>
          {row('Reply', 'reply', () => onReply(m))}
          {row(m.pinned ? 'Unpin' : 'Pin', 'pin', () => void session.pinMessage(m.id, !m.pinned))}
          {row(m.starred ? 'Remove star' : 'Star', 'star', () => void session.starMessage(m.id, !m.starred))}
          {m.mine && m.kind === 'text' && row('Edit', 'edit', () => onEdit(m))}
          {m.kind === 'img' && !m.once && m.imgKey ? row('Save to gallery', 'download', () => void session.saveImage(m.id)) : null}
          {m.kind === 'img' && !m.once && m.thumb ? row('Add to album', 'image', () => onAlbum(m.id)) : null}
          {m.mine && row('Delete for both', 'trash', () => void session.deleteMine(m.id), true)}
        </Animated.View>
      </Pressable>
    </Modal>
  );
}

/** Floating heart when your partner taps "thinking of you". */
function Hearts({ at }: { at: number }) {
  const t = useTheme();
  const y = useSharedValue(0);
  const o = useSharedValue(0);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (!at) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    y.value = 0; o.value = 1;
    y.value = withTiming(-260, { duration: 1500, easing: Easing.out(Easing.cubic) });
    o.value = withSequence(withTiming(1, { duration: 100 }), withDelay(900, withTiming(0, { duration: 500 })));
  }, [at, y, o]);
  const s = useAnimatedStyle(() => ({ opacity: o.value, transform: [{ translateY: y.value }, { scale: 1 + (-y.value / 260) * 0.6 }] }));
  return (
    <Animated.View pointerEvents="none" style={[{ position: 'absolute', bottom: 120, alignSelf: 'center' }, s]}>
      <Icon name="heart" size={72} color={t.accent} stroke={2.4} />
    </Animated.View>
  );
}
