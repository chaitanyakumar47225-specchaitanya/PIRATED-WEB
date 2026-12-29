package in.silentkey.piratedweb;

import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.view.View;
import android.widget.ProgressBar;
import android.widget.TextView;

public final class BacklogAlarmHelper {

    public static final class Tier {
        public final String key;
        public final int level;
        public final String label;
        public final int accentColor;
        public final int strokeColor;
        public final int bgTintColor;
        public final boolean isPulsing;

        Tier(String key, int level, String label, int accentColor, int strokeColor, int bgTintColor, boolean isPulsing) {
            this.key = key;
            this.level = level;
            this.label = label;
            this.accentColor = accentColor;
            this.strokeColor = strokeColor;
            this.bgTintColor = bgTintColor;
            this.isPulsing = isPulsing;
        }
    }

    private static final int TAG_PULSE_ANIM = 0x7f0a1234;

    private BacklogAlarmHelper() {}

    public static Tier resolveTier(long backlogSeconds, boolean isFolderScope) {
        long safeSec = Math.max(0L, backlogSeconds);
        if (safeSec < 60L) {
            return new Tier("cleared", 0, "ALL CAUGHT UP",
                    Color.parseColor("#34D399"),
                    Color.parseColor("#5534D399"),
                    Color.parseColor("#102927"),
                    false);
        }
        double hours = safeSec / 3600.0;
        double c1 = isFolderScope ? 2.0 : 5.0;
        double c2 = isFolderScope ? 6.0 : 15.0;
        double c3 = isFolderScope ? 12.0 : 30.0;
        double c4 = isFolderScope ? 25.0 : 50.0;

        if (hours < c1) {
            return new Tier("low", 1, "ON TRACK",
                    Color.parseColor("#38BDF8"),
                    Color.parseColor("#5538BDF8"),
                    Color.parseColor("#0F1E36"),
                    false);
        }
        if (hours < c2) {
            return new Tier("moderate", 2, "BACKLOG BUILDING",
                    Color.parseColor("#F59E0B"),
                    Color.parseColor("#AA F59E0B".replace(" ", "")),
                    Color.parseColor("#241C14"),
                    false);
        }
        if (hours < c3) {
            return new Tier("high", 3, "HIGH BACKLOG",
                    Color.parseColor("#F97316"),
                    Color.parseColor("#CCF97316"),
                    Color.parseColor("#2B1814"),
                    false);
        }
        if (hours < c4) {
            return new Tier("severe", 4, "SEVERE BACKLOG · LOCK IN",
                    Color.parseColor("#EF4444"),
                    Color.parseColor("#EEEF4444"),
                    Color.parseColor("#331219"),
                    false);
        }
        return new Tier("critical", 5, "CRITICAL EMERGENCY · CLEAR NOW!",
                Color.parseColor("#FF2D55"),
                Color.parseColor("#FFFF2D55"),
                Color.parseColor("#42101E"),
                true);
    }

    public static void applyToCard(View card, TextView badgeView, TextView backlogText, ProgressBar progressBar, Tier tier) {
        if (tier == null) return;

        if (card != null) {
            Object prevAnim = card.getTag(TAG_PULSE_ANIM);
            if (prevAnim instanceof ObjectAnimator) {
                ((ObjectAnimator) prevAnim).cancel();
                card.setTag(TAG_PULSE_ANIM, null);
            }
            card.setAlpha(1.0f);

            float density = card.getResources().getDisplayMetrics().density;
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(tier.bgTintColor);
            bg.setCornerRadius(14f * density);
            bg.setStroke(Math.round((tier.level >= 4 ? 2.5f : 1.5f) * density), tier.strokeColor);
            card.setBackground(bg);

            if (tier.isPulsing) {
                ObjectAnimator pulse = ObjectAnimator.ofFloat(card, "alpha", 1.0f, 0.78f, 1.0f);
                pulse.setDuration(1400);
                pulse.setRepeatCount(ValueAnimator.INFINITE);
                pulse.setRepeatMode(ValueAnimator.RESTART);
                pulse.start();
                card.setTag(TAG_PULSE_ANIM, pulse);
            }
        }

        if (backlogText != null) {
            backlogText.setTextColor(tier.accentColor);
        }

        if (badgeView != null) {
            badgeView.setVisibility(View.VISIBLE);
            badgeView.setText(tier.label);
            badgeView.setTextColor(tier.accentColor);
            float density = badgeView.getResources().getDisplayMetrics().density;
            GradientDrawable pill = new GradientDrawable();
            pill.setColor(Color.parseColor("#111827"));
            pill.setCornerRadius(999f);
            pill.setStroke(Math.round(1.2f * density), tier.accentColor);
            badgeView.setBackground(pill);
        }

        if (progressBar != null && tier.level >= 4) {
            progressBar.setProgressTintList(ColorStateList.valueOf(tier.accentColor));
        }
    }
}
