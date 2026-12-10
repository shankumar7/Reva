// Tapping your partner's picture in the chat: their name (which you can change), the heart, your favourite
// messages, and a calendar that takes you to any day you talked.
import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeInDown } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { Clay, ClayPress, H1, Label } from '../ui/Clay';
import { Icon } from '../ui/Icon';
import { fonts, useTheme } from '../theme';
import type { Msg } from '../core/db';
import { dayKey, messageDays, monthGrid, shiftMonth } from '../core/calendar';
import { daysTogether } from '../core/days';

const WEEK = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

function preview(m: Msg) {
  return m.kind === 'img' ? 'Photo' : m.kind === 'aud' ? 'Voice note' : m.kind === 'stk' ? 'Sticker' : m.text;
}

export function PartnerSheet({ open, onClose, nickname, status, statusColor, since, messages, onRename, onHeart, onJump, onAllStarred, onDays }: {
  open: boolean; onClose: () => void; nickname: string; status: string; statusColor: string; since?: string; messages: Msg[];
  onRename: (name: string) => void; onHeart: () => void; onJump: (id: string) => void; onAllStarred: () => void; onDays: () => void;
}) {
  const t = useTheme();
  const ins = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(nickname);
  const days = useMemo(() => messageDays(messages), [messages]);
  const starred = useMemo(() => messages.filter((m) => m.starred && !m.deleted).reverse(), [messages]);
  const latest = messages.length ? new Date(messages[messages.length - 1].ts) : new Date();
  const [ym, setYm] = useState({ year: latest.getFullYear(), month: latest.getMonth() });
  const together = daysTogether(since ?? '');

  // each time it opens: the current name, and the month of the latest message
  useEffect(() => {
    if (!open) return;
    setEditing(false);
    setName(nickname);
    setYm({ year: latest.getFullYear(), month: latest.getMonth() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;
  const initial = (nickname.trim()[0] ?? 'U').toUpperCase();
  const today = dayKey(Date.now());
  const first = messages.length ? new Date(messages[0].ts) : new Date();
  const canBack = ym.year > first.getFullYear() || (ym.year === first.getFullYear() && ym.month > first.getMonth());
  const now = new Date();
  const canNext = ym.year < now.getFullYear() || (ym.year === now.getFullYear() && ym.month < now.getMonth());
  const monthName = new Date(ym.year, ym.month, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  function saveName() {
    const n = name.trim().slice(0, 30);
    if (n && n !== nickname) onRename(n);
    setEditing(false);
  }

  return (
    <Modal transparent animationType="fade" onRequestClose={editing ? () => setEditing(false) : onClose} statusBarTranslucent>
      <Pressable onPress={onClose} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }}>
        <Animated.View entering={FadeInDown.duration(200)} style={{ maxHeight: height * 0.88 }}>
          <Pressable>
            <Clay radius={30} style={{ margin: 12, marginBottom: ins.bottom + 12, paddingVertical: 18, overflow: 'hidden' }}>
              <ScrollView contentContainerStyle={{ paddingHorizontal: 18, gap: 18 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
                {/* who */}
                <View style={{ alignItems: 'center', gap: 8 }}>
                  <Clay radius={36} color={t.accent} style={{ width: 72, height: 72, alignItems: 'center', justifyContent: 'center' }}>
                    <Text style={{ color: t.onAccent, fontFamily: fonts.display, fontSize: 36 }}>{initial}</Text>
                  </Clay>
                  {editing ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, alignSelf: 'stretch' }}>
                      <Clay radius={18} style={{ flex: 1, paddingHorizontal: 14 }}>
                        <TextInput autoFocus value={name} onChangeText={setName} maxLength={30} onSubmitEditing={saveName} returnKeyType="done"
                          placeholder="Her name" placeholderTextColor={t.textDim}
                          style={{ paddingVertical: 12, color: t.text, fontFamily: fonts.bold, fontSize: 18 }} />
                      </Clay>
                      <ClayPress onPress={saveName} radius={22} color={t.accent} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }} label="Save the name">
                        <Icon name="check" size={22} color={t.onAccent} />
                      </ClayPress>
                    </View>
                  ) : (
                    <Pressable onPress={() => setEditing(true)} hitSlop={8} accessibilityLabel="Change the name" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <H1 style={{ fontSize: 32, lineHeight: 36 }}>{nickname}</H1>
                      <Icon name="edit" size={18} color={t.textDim} />
                    </Pressable>
                  )}
                  <Label style={{ color: statusColor }}>{status}</Label>
                </View>

                {/* the heart, and the days together */}
                <View style={{ flexDirection: 'row', gap: 12 }}>
                  <ClayPress onPress={() => { onHeart(); Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {}); }} radius={22} color={t.accent}
                    style={{ flex: 1, paddingVertical: 14, alignItems: 'center', gap: 4 }} label="Send a heart">
                    <Icon name="heart" size={24} color={t.onAccent} />
                    <Text style={{ color: t.onAccent, fontFamily: fonts.bold, fontSize: 13 }}>Thinking of you</Text>
                  </ClayPress>
                  <ClayPress onPress={() => { onClose(); onDays(); }} radius={22} style={{ flex: 1, paddingVertical: 14, alignItems: 'center', gap: 4 }} label="Our days together">
                    <Text style={{ color: t.accent, fontFamily: fonts.display, fontSize: 22, lineHeight: 26 }}>{together > 0 ? `Day ${together.toLocaleString()}` : 'Set a date'}</Text>
                    <Text style={{ color: t.textDim, fontFamily: fonts.bold, fontSize: 13 }}>Together</Text>
                  </ClayPress>
                </View>

                {/* favourites */}
                <View style={{ gap: 10 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <Label>Favourites</Label>
                    {starred.length > 3 && (
                      <Pressable hitSlop={8} onPress={() => { onClose(); onAllStarred(); }}><Label style={{ color: t.accent }}>See all {starred.length}</Label></Pressable>
                    )}
                  </View>
                  {starred.length === 0 ? (
                    <Text style={{ color: t.textDim, fontFamily: fonts.body, fontSize: 13 }}>Hold a message and tap the star to keep it here.</Text>
                  ) : starred.slice(0, 3).map((m) => (
                    <ClayPress key={m.id} onPress={() => { onClose(); onJump(m.id); }} radius={16} depth={0.6} style={{ paddingVertical: 10, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 10 }} label="Go to this message">
                      <Icon name="star" size={16} color={t.accent} />
                      <Text numberOfLines={1} style={{ flex: 1, color: t.text, fontFamily: fonts.medium, fontSize: 14 }}>{preview(m)}</Text>
                      <Text style={{ color: t.textDim, fontFamily: fonts.body, fontSize: 11 }}>{new Date(m.ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</Text>
                    </ClayPress>
                  ))}
                </View>

                {/* calendar: tap a day to read it */}
                <View style={{ gap: 10 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                    <Label style={{ flex: 1 }}>Go to a day</Label>
                    <Pressable disabled={!canBack} hitSlop={10} onPress={() => setYm(shiftMonth(ym.year, ym.month, -1))} accessibilityLabel="Previous month" style={{ padding: 4, opacity: canBack ? 1 : 0.25 }}>
                      <Icon name="back" size={18} color={t.text} />
                    </Pressable>
                    <Text style={{ color: t.text, fontFamily: fonts.bold, fontSize: 14, minWidth: 130, textAlign: 'center' }}>{monthName}</Text>
                    <Pressable disabled={!canNext} hitSlop={10} onPress={() => setYm(shiftMonth(ym.year, ym.month, 1))} accessibilityLabel="Next month" style={{ padding: 4, opacity: canNext ? 1 : 0.25, transform: [{ rotate: '180deg' }] }}>
                      <Icon name="back" size={18} color={t.text} />
                    </Pressable>
                  </View>
                  <View style={{ flexDirection: 'row' }}>
                    {WEEK.map((d, i) => <Text key={i} style={{ flex: 1, textAlign: 'center', color: t.textDim, fontFamily: fonts.medium, fontSize: 11 }}>{d}</Text>)}
                  </View>
                  {monthGrid(ym.year, ym.month).map((week, wi) => (
                    <View key={wi} style={{ flexDirection: 'row' }}>
                      {week.map((d, di) => {
                        if (d === null) return <View key={di} style={{ flex: 1, height: 40 }} />;
                        const key = `${ym.year}-${String(ym.month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
                        const has = days.get(key);
                        const isToday = key === today;
                        return (
                          <Pressable key={di} disabled={!has} onPress={() => { if (has) { onClose(); onJump(has.first); } }}
                            accessibilityLabel={has ? `${d}: ${has.count} messages` : `${d}: no messages`}
                            style={{ flex: 1, height: 40, alignItems: 'center', justifyContent: 'center' }}>
                            <View style={{
                              width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center',
                              backgroundColor: has ? t.accent : 'transparent', borderWidth: isToday ? 1.5 : 0, borderColor: t.accent,
                            }}>
                              <Text style={{ color: has ? t.onAccent : t.textDim, fontFamily: has ? fonts.bold : fonts.body, fontSize: 13, opacity: has ? 1 : 0.6 }}>{d}</Text>
                            </View>
                          </Pressable>
                        );
                      })}
                    </View>
                  ))}
                </View>
              </ScrollView>
            </Clay>
          </Pressable>
        </Animated.View>
      </Pressable>
    </Modal>
  );
}
