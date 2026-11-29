package dev.jblaak.switchboard.ui.home

import android.content.res.Configuration
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import dev.jblaak.switchboard.R
import dev.jblaak.switchboard.theme.SwitchboardTheme
import dev.jblaak.switchboard.ui.connected.HomeTab
import dev.jblaak.switchboard.ui.connected.SessionsIcon
import dev.jblaak.switchboard.ui.connected.StackIcon
import dev.jblaak.switchboard.ui.plans.PlansScreen
import dev.jblaak.switchboard.ui.plans.PlansState

/** Home: the session list and the plans, as two tabs along the bottom. */
@Composable
fun HomeScreen(
    tab: HomeTab,
    onTabSelected: (HomeTab) -> Unit,
    sessions: @Composable () -> Unit,
    plans: @Composable () -> Unit,
) {
    val colors = SwitchboardTheme.colors
    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background),
    ) {
        Box(
            Modifier
                .weight(1f)
                .fillMaxWidth()
                .consumeWindowInsets(WindowInsets.navigationBars),
        ) {
            Crossfade(targetState = tab, animationSpec = tween(180), label = "home tab") { shown ->
                when (shown) {
                    HomeTab.Sessions -> sessions()
                    HomeTab.Plans -> plans()
                }
            }
        }
        NavigationBar(containerColor = colors.bgPanel, tonalElevation = 0.dp) {
            for (item in HomeTab.entries) {
                NavigationBarItem(
                    selected = item == tab,
                    onClick = { onTabSelected(item) },
                    icon = {
                        Icon(
                            imageVector = if (item == HomeTab.Sessions) SessionsIcon else StackIcon,
                            contentDescription = null,
                            modifier = Modifier.size(22.dp),
                        )
                    },
                    label = {
                        Text(
                            stringResource(if (item == HomeTab.Sessions) R.string.home_tab_sessions else R.string.home_tab_plans),
                            style = MaterialTheme.typography.labelMedium,
                        )
                    },
                    colors = NavigationBarItemDefaults.colors(
                        selectedIconColor = colors.textStrong,
                        selectedTextColor = colors.textStrong,
                        indicatorColor = colors.running.fill,
                        unselectedIconColor = colors.textFaint,
                        unselectedTextColor = colors.textMuted,
                    ),
                )
            }
        }
    }
}

@Preview(name = "Dark", uiMode = Configuration.UI_MODE_NIGHT_YES)
@Preview(name = "Light", uiMode = Configuration.UI_MODE_NIGHT_NO)
@Composable
internal fun HomeScreenPreview() {
    SwitchboardTheme {
        HomeScreen(
            tab = HomeTab.Plans,
            onTabSelected = {},
            sessions = {},
            plans = { PlansScreen(PlansState.Loading, onRefresh = {}, onPlanClick = {}) },
        )
    }
}
