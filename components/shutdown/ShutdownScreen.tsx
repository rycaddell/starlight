import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Dimensions,
  ActivityIndicator,
  Alert,
  Linking,
  ScrollView,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Video, ResizeMode } from 'expo-av';
import * as Sentry from '@sentry/react-native';
import { useAuth } from '../../contexts/AuthContext';
import { supabase } from '../../lib/supabase/client';
import { exportAndShare } from '../../lib/shutdown/exportPdf';
import { SHUTDOWN_DATE_LABEL, VENMO_URL } from '../../lib/shutdown/config';
import { colors, typography, spacing, borderRadius, fontFamily } from '../../theme/designTokens';

const { width, height } = Dimensions.get('window');

type DataState = 'checking' | 'hasData' | 'noData';

async function userHasData(userId: string): Promise<boolean> {
  if (!supabase) return true; // let the export attempt surface the real error
  const [j, m] = await Promise.all([
    supabase.from('journals').select('id', { count: 'exact', head: true }).eq('custom_user_id', userId),
    supabase
      .from('mirrors')
      .select('id', { count: 'exact', head: true })
      .eq('custom_user_id', userId)
      .eq('status', 'completed'),
  ]);
  if (j.error || m.error) return true; // don't block the button on a failed check
  return (j.count ?? 0) + (m.count ?? 0) > 0;
}

export function ShutdownScreen() {
  const { user, signOut } = useAuth();
  const [dataState, setDataState] = useState<DataState>(user?.id ? 'checking' : 'noData');
  const [isExporting, setIsExporting] = useState(false);

  useEffect(() => {
    if (!user?.id) {
      setDataState('noData');
      return;
    }
    let cancelled = false;
    setDataState('checking');
    userHasData(user.id).then((has) => {
      if (!cancelled) setDataState(has ? 'hasData' : 'noData');
    });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  const handleDownload = async () => {
    if (!user?.id || isExporting) return;
    setIsExporting(true);
    try {
      const exported = await exportAndShare(user.id, user.display_name);
      if (!exported) setDataState('noData');
    } catch (error) {
      Sentry.captureException(error, { tags: { component: 'ShutdownScreen', action: 'exportPdf' } });
      Alert.alert("Couldn't create your PDF", 'Check your connection and try again.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleVenmo = () => {
    Linking.openURL(VENMO_URL).catch(() => {});
  };

  const downloadDisabled = isExporting || dataState !== 'hasData';
  const downloadLabel =
    dataState === 'noData'
      ? 'No journals to download'
      : isExporting
        ? 'Preparing your PDF…'
        : 'Download my journals & mirrors';

  return (
    <View style={styles.container}>
      <Video
        source={require('../../assets/background-video.mp4')}
        style={styles.backgroundVideo}
        resizeMode={ResizeMode.COVER}
        isLooping
        isMuted
        shouldPlay
      />
      <View style={styles.overlay} />
      <SafeAreaView style={styles.safeArea}>
        <ScrollView contentContainerStyle={styles.content} bounces={false}>
          <View style={styles.textSection}>
            <Text style={styles.title}>Oxbow Journal is shutting down</Text>
            <Text style={styles.body}>Thank you for being part of Oxbow Journal.</Text>
            <Text style={styles.body}>
              We&apos;ve made the hard decision to shut down the app on <Text style={styles.bold}>{SHUTDOWN_DATE_LABEL}</Text>. To download your journals
              and mirrors before then, tap below.
            </Text>
            <Text style={styles.body}>
              If you&apos;d like to send a thank-you gift to the founding team, you can Venmo us at:{'\n'}
              <Text style={[styles.bold, styles.link]} onPress={handleVenmo} accessibilityRole="link">
                @Ryan-Caddell
              </Text>
            </Text>
          </View>

          <View style={styles.buttonSection}>
            <TouchableOpacity
              style={[styles.primaryButton, downloadDisabled && styles.buttonInactive]}
              onPress={handleDownload}
              disabled={downloadDisabled}
              accessibilityRole="button"
              accessibilityState={{ disabled: downloadDisabled, busy: isExporting }}
            >
              {(isExporting || dataState === 'checking') && (
                <ActivityIndicator color={colors.text.white} style={styles.spinner} />
              )}
              <Text style={styles.buttonText}>{downloadLabel}</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.secondaryButton, isExporting && styles.dimmed]}
              onPress={handleVenmo}
              disabled={isExporting}
              accessibilityRole="link"
            >
              <Text style={styles.buttonText}>Send a thank-you on Venmo</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.signOut, isExporting && styles.dimmed]}
              onPress={signOut}
              disabled={isExporting}
              accessibilityRole="button"
            >
              <Text style={styles.signOutText}>Sign out</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

const textShadow = {
  textShadowColor: 'rgba(0, 0, 0, 0.5)',
  textShadowOffset: { width: 0, height: 1 },
  textShadowRadius: 2,
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  backgroundVideo: {
    position: 'absolute',
    top: 0,
    left: 0,
    bottom: 0,
    right: 0,
    width,
    height,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
  },
  safeArea: { flex: 1 },
  content: {
    flexGrow: 1,
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xxxl,
    paddingTop: 32,
    paddingBottom: 32,
  },
  textSection: {
    marginTop: 60,
    gap: spacing.l,
  },
  title: {
    fontFamily: fontFamily.primary,
    fontSize: 40,
    fontWeight: '900',
    color: colors.text.white,
    marginBottom: spacing.s,
    textShadowColor: 'rgba(0, 0, 0, 0.5)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 4,
  },
  body: {
    fontFamily: fontFamily.primary,
    fontSize: 17,
    lineHeight: 26,
    fontWeight: '400',
    color: colors.text.white,
    ...textShadow,
  },
  bold: {
    fontWeight: '700',
  },
  link: {
    textDecorationLine: 'underline',
  },
  buttonSection: {
    marginTop: spacing.xxxl,
    gap: spacing.m,
  },
  primaryButton: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: colors.text.primary,
    borderRadius: borderRadius.button,
    paddingVertical: spacing.xl,
  },
  secondaryButton: {
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    borderRadius: borderRadius.button,
    paddingVertical: spacing.xl,
    alignItems: 'center',
  },
  buttonInactive: {
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
  },
  dimmed: {
    opacity: 0.5,
  },
  spinner: {
    marginRight: spacing.s,
  },
  buttonText: {
    ...typography.heading.s,
    color: colors.text.white,
    textAlign: 'center',
  },
  signOut: {
    alignItems: 'center',
    paddingVertical: spacing.m,
    marginTop: spacing.xs,
  },
  signOutText: {
    fontFamily: fontFamily.primary,
    fontSize: 15,
    color: colors.text.white,
    opacity: 0.85,
    ...textShadow,
  },
});
