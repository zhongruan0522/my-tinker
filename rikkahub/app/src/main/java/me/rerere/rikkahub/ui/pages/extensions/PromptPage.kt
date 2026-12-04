package me.rerere.rikkahub.ui.pages.extensions

import androidx.annotation.StringRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.FloatingToolbarDefaults.ScreenOffset
import androidx.compose.material3.FloatingToolbarDefaults.floatingToolbarVerticalNestedScroll
import androidx.compose.material3.HorizontalFloatingToolbar
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.LargeFlexibleTopAppBar
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import me.rerere.ai.core.MessageRole
import me.rerere.hugeicons.HugeIcons
import me.rerere.hugeicons.stroke.Add01
import me.rerere.hugeicons.stroke.ArrowDown01
import me.rerere.hugeicons.stroke.Book01
import me.rerere.hugeicons.stroke.Cancel01
import me.rerere.hugeicons.stroke.Delete01
import me.rerere.hugeicons.stroke.Download01
import me.rerere.hugeicons.stroke.FileDownload
import me.rerere.hugeicons.stroke.FileImport
import me.rerere.hugeicons.stroke.MagicWand01
import me.rerere.hugeicons.stroke.Settings03
import me.rerere.hugeicons.stroke.Share03
import me.rerere.rikkahub.R
import me.rerere.rikkahub.data.export.LorebookSerializer
import me.rerere.rikkahub.data.export.ModeInjectionSerializer
import me.rerere.rikkahub.data.export.UnsupportedWorldInfoException
import me.rerere.rikkahub.data.datastore.WorldInfoSetting
import me.rerere.rikkahub.ui.hooks.rememberExporter
import me.rerere.rikkahub.ui.hooks.rememberImporter
import me.rerere.rikkahub.data.model.InjectionPosition
import me.rerere.rikkahub.data.model.Lorebook
import me.rerere.rikkahub.data.model.LorebookEntry
import me.rerere.rikkahub.data.model.WorldInfoLogic
import me.rerere.rikkahub.data.model.WorldInfoPosition
import me.rerere.rikkahub.data.model.PromptInjection
import me.rerere.rikkahub.ui.components.ai.ExtensionEmptyState
import me.rerere.rikkahub.ui.components.nav.BackButton
import me.rerere.rikkahub.ui.components.ui.CardGroupIcon
import me.rerere.rikkahub.ui.components.ui.ConnectedChoiceButtons
import me.rerere.rikkahub.ui.components.ui.ConnectedChoiceLabel
import me.rerere.rikkahub.ui.components.ui.ExportDialog
import me.rerere.rikkahub.ui.components.ui.ItemAction
import me.rerere.rikkahub.ui.components.ui.ItemActionMenu
import me.rerere.rikkahub.ui.components.ui.PagerTab
import me.rerere.rikkahub.ui.components.ui.PagerTabs
import me.rerere.rikkahub.ui.components.ui.Tag
import me.rerere.rikkahub.ui.components.ui.TagType
import me.rerere.rikkahub.ui.components.ui.cardGroupItemShape
import me.rerere.rikkahub.ui.components.ui.longPressReorder
import me.rerere.rikkahub.ui.context.LocalToaster
import me.rerere.ui.toast.ToastType
import me.rerere.rikkahub.ui.hooks.useEditState
import me.rerere.rikkahub.ui.theme.CustomColors
import me.rerere.rikkahub.utils.plus
import me.rerere.ui.components.FormItem
import me.rerere.ui.components.RikkaConfirmDialog
import me.rerere.ui.components.Select
import org.koin.androidx.compose.koinViewModel
import sh.calvin.reorderable.ReorderableColumn
import sh.calvin.reorderable.ReorderableItem
import sh.calvin.reorderable.rememberReorderableLazyListState

private enum class PromptTab(
    override val icon: ImageVector,
    @param:StringRes private val labelRes: Int,
) : PagerTab {
    MODE_INJECTIONS(HugeIcons.MagicWand01, R.string.prompt_page_mode_injection_tab),
    LOREBOOKS(HugeIcons.Book01, R.string.prompt_page_lorebook_tab);

    override val label: String
        @Composable get() = stringResource(labelRes)
}

@Composable
fun PromptPage(vm: PromptVM = koinViewModel()) {
    val settings by vm.settings.collectAsStateWithLifecycle()
    val pagerState = rememberPagerState { PromptTab.entries.size }
    val scrollBehavior = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()

    Scaffold(
        topBar = {
            LargeFlexibleTopAppBar(
                navigationIcon = { BackButton() },
                title = { Text(stringResource(R.string.prompt_page_title)) },
                scrollBehavior = scrollBehavior,
                colors = CustomColors.topBarColors,
            )
        },
        modifier = Modifier.nestedScroll(scrollBehavior.nestedScrollConnection),
        containerColor = CustomColors.topBarColors.containerColor,
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
        ) {
            PagerTabs(
                pagerState = pagerState,
                tabs = PromptTab.entries,
                modifier = Modifier.padding(bottom = 4.dp),
                contentPadding = PaddingValues(horizontal = 16.dp),
            )

            HorizontalPager(
                state = pagerState,
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f),
            ) { page ->
                when (PromptTab.entries[page]) {
                    PromptTab.MODE_INJECTIONS -> ModeInjectionTab(
                        modeInjections = settings.modeInjections,
                        onUpdate = { vm.updateSettings { latest -> latest.copy(modeInjections = it) } }
                    )

                    PromptTab.LOREBOOKS -> LorebookTab(
                        lorebooks = settings.lorebooks,
                        worldInfoSetting = settings.worldInfoSetting,
                        onUpdate = { vm.updateSettings { latest -> latest.copy(lorebooks = it) } },
                        onUpdateWorldInfoSetting = { setting ->
                            vm.updateSettings { latest -> latest.copy(worldInfoSetting = setting) }
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun ModeInjectionTab(
    modeInjections: List<PromptInjection.ModeInjection>,
    onUpdate: (List<PromptInjection.ModeInjection>) -> Unit
) {
    var expanded by rememberSaveable { mutableStateOf(true) }
    val lazyListState = rememberLazyListState()
    val toaster = LocalToaster.current
    val currentModeInjections by rememberUpdatedState(modeInjections)
    val reorderableState = rememberReorderableLazyListState(lazyListState) { from, to ->
        val newList = modeInjections.toMutableList()
        val item = newList.removeAt(from.index)
        newList.add(to.index, item)
        onUpdate(newList)
    }
    val editState = useEditState<PromptInjection.ModeInjection> { edited ->
        val index = modeInjections.indexOfFirst { it.id == edited.id }
        if (index >= 0) {
            onUpdate(modeInjections.toMutableList().apply { set(index, edited) })
        } else {
            onUpdate(modeInjections + edited)
        }
    }
    val importSuccessMsg = stringResource(R.string.export_import_success)
    val importFailedMsg = stringResource(R.string.export_import_failed)
    val importer = rememberImporter(ModeInjectionSerializer) { result ->
        result.onSuccess { imported ->
            onUpdate(currentModeInjections + imported)
            toaster.show(importSuccessMsg)
        }.onFailure { error ->
            toaster.show(importFailedMsg.format(error.message))
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        if (modeInjections.isEmpty()) {
            ExtensionEmptyState(
                message = stringResource(R.string.prompt_page_mode_injection_empty),
                description = stringResource(R.string.prompt_page_empty_hint),
                icon = HugeIcons.MagicWand01,
            )
        } else {
            LazyColumn(
                modifier = Modifier
                    .fillMaxSize()
                    .floatingToolbarVerticalNestedScroll(
                        expanded = expanded,
                        onExpand = { expanded = true },
                        onCollapse = { expanded = false }
                    ),
                contentPadding = PaddingValues(start = 16.dp, top = 8.dp, end = 16.dp, bottom = 128.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                state = lazyListState
            ) {
                items(modeInjections, key = { it.id }) { injection ->
                    ReorderableItem(
                        state = reorderableState,
                        key = injection.id
                    ) { isDragging ->
                        ModeInjectionCard(
                            injection = injection,
                            modifier = longPressReorder(isDragging),
                            onEdit = { editState.open(injection) },
                            onDelete = { onUpdate(modeInjections - injection) }
                        )
                    }
                }
            }
        }

        HorizontalFloatingToolbar(
            expanded = expanded,
            colors = CustomColors.floatingToolbarColors,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .offset(y = -ScreenOffset),
            leadingContent = {
                IconButton(onClick = { importer.importFromFile() }) {
                    Icon(HugeIcons.FileImport, null)
                }
            },
        ) {
            Button(onClick = { editState.open(PromptInjection.ModeInjection()) }) {
                Row(
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(HugeIcons.Add01, null)
                    AnimatedVisibility(expanded) {
                        Row {
                            Spacer(modifier = Modifier.size(8.dp))
                            Text(stringResource(R.string.prompt_page_add_mode_injection))
                        }
                    }
                }
            }
        }
    }

    if (editState.isEditing) {
        editState.currentState?.let { state ->
            ModeInjectionEditSheet(
                injection = state,
                onDismiss = { editState.dismiss() },
                onConfirm = { editState.confirm() },
                onEdit = { editState.currentState = it }
            )
        }
    }
}

@Composable
private fun ModeInjectionCard(
    injection: PromptInjection.ModeInjection,
    modifier: Modifier = Modifier,
    onEdit: () -> Unit,
    onDelete: () -> Unit
) {
    var showExportDialog by remember { mutableStateOf(false) }
    var showDeleteDialog by remember { mutableStateOf(false) }
    val exporter = rememberExporter(injection, ModeInjectionSerializer)

    Card(
        onClick = onEdit,
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(
            containerColor = CustomColors.listItemColors.containerColor
        )
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 16.dp, top = 12.dp, end = 4.dp, bottom = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            // 停用的条目图标褪成中性色
            CardGroupIcon(
                icon = HugeIcons.MagicWand01,
                containerColor = if (injection.enabled) {
                    MaterialTheme.colorScheme.primaryContainer
                } else {
                    MaterialTheme.colorScheme.surfaceContainerHighest
                },
                contentColor = if (injection.enabled) {
                    MaterialTheme.colorScheme.onPrimaryContainer
                } else {
                    MaterialTheme.colorScheme.onSurfaceVariant
                },
            )
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Text(
                    text = injection.name.ifEmpty { stringResource(R.string.prompt_page_unnamed) },
                    style = MaterialTheme.typography.titleMediumEmphasized,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Tag(type = TagType.INFO) {
                        Text(getPositionLabel(injection.position))
                    }
                    Tag(type = TagType.DEFAULT) {
                        Text(stringResource(R.string.prompt_page_priority_format, injection.priority))
                    }
                    if (!injection.enabled) {
                        Tag(type = TagType.WARNING) {
                            Text(stringResource(R.string.prompt_page_disabled))
                        }
                    }
                }
            }
            ItemActionMenu(
                actions = listOf(
                    ItemAction(
                        text = stringResource(R.string.export_title),
                        icon = HugeIcons.Share03,
                        onClick = { showExportDialog = true },
                    ),
                    ItemAction(
                        text = stringResource(R.string.prompt_page_delete),
                        icon = HugeIcons.Delete01,
                        destructive = true,
                        onClick = { showDeleteDialog = true },
                    ),
                )
            )
        }
    }

    RikkaConfirmDialog(
        show = showDeleteDialog,
        title = stringResource(R.string.confirm_delete),
        confirmText = stringResource(R.string.delete),
        dismissText = stringResource(R.string.cancel),
        onConfirm = {
            showDeleteDialog = false
            onDelete()
        },
        onDismiss = { showDeleteDialog = false },
    ) {
        Text(stringResource(R.string.common_delete_confirm_message, injection.name))
    }

    if (showExportDialog) {
        ExportDialog(
            exporter = exporter,
            onDismiss = { showExportDialog = false }
        )
    }
}

@Composable
private fun ModeInjectionEditSheet(
    injection: PromptInjection.ModeInjection,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit,
    onEdit: (PromptInjection.ModeInjection) -> Unit
) {
    val toaster = LocalToaster.current
    val sheetState = rememberBottomSheetState(initialValue = SheetValue.Hidden, enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded))
    val scope = rememberCoroutineScope()

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        sheetGesturesEnabled = false,
        dragHandle = {
            IconButton(onClick = {
                scope.launch {
                    sheetState.hide()
                    onDismiss()
                }
            }) {
                Icon(HugeIcons.ArrowDown01, null)
            }
        }
    ) {
        var priorityInput by remember(injection.id) {
            mutableStateOf(injection.priority.toString())
        }
        var injectDepthInput by remember(injection.id) {
            mutableStateOf(injection.injectDepth.toString())
        }
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.9f)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            Text(
                text = stringResource(R.string.prompt_page_edit_mode_injection),
                style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.align(Alignment.CenterHorizontally)
            )

            Column(
                modifier = Modifier
                    .weight(1f)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(16.dp)
            ) {
                OutlinedTextField(
                    value = injection.name,
                    onValueChange = { onEdit(injection.copy(name = it)) },
                    label = { Text(stringResource(R.string.prompt_page_name)) },
                    modifier = Modifier.fillMaxWidth()
                )

                FormItem(
                    label = { Text(stringResource(R.string.prompt_page_enabled)) },
                    tail = {
                        Switch(
                            checked = injection.enabled,
                            onCheckedChange = { onEdit(injection.copy(enabled = it)) }
                        )
                    }
                )

                OutlinedTextField(
                    value = priorityInput,
                    onValueChange = { input ->
                        priorityInput = input
                        // 编辑期间允许清空/输入中间态，确认落库时再校验
                        input.toIntOrNull()?.let { p -> onEdit(injection.copy(priority = p)) }
                    },
                    label = { Text(stringResource(R.string.prompt_page_priority_label)) },
                    modifier = Modifier.fillMaxWidth(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number)
                )

                Text(
                    stringResource(R.string.prompt_page_injection_position),
                    style = MaterialTheme.typography.titleSmall
                )
                InjectionPositionSelector(
                    position = injection.position,
                    onSelect = { onEdit(injection.copy(position = it)) }
                )

                AnimatedVisibility(visible = injection.position == InjectionPosition.AT_DEPTH) {
                    OutlinedTextField(
                        value = injectDepthInput,
                        onValueChange = { input ->
                            injectDepthInput = input
                            input.toIntOrNull()?.let { d ->
                                onEdit(injection.copy(injectDepth = d.coerceAtLeast(1)))
                            }
                        },
                        label = { Text(stringResource(R.string.prompt_page_inject_depth)) },
                        modifier = Modifier.fillMaxWidth(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number)
                    )
                }

                AnimatedVisibility(visible = injection.position.usesStandaloneMessage()) {
                    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                        Text(
                            stringResource(R.string.prompt_page_injection_role),
                            style = MaterialTheme.typography.titleSmall
                        )
                        InjectionRoleSelector(
                            role = injection.role,
                            onSelect = { onEdit(injection.copy(role = it)) }
                        )
                    }
                }

                OutlinedTextField(
                    value = injection.content,
                    onValueChange = { onEdit(injection.copy(content = it)) },
                    label = { Text(stringResource(R.string.prompt_page_injection_content)) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(200.dp),
                    minLines = 5
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)
            ) {
                TextButton(onClick = onDismiss) {
                    Text(stringResource(R.string.prompt_page_cancel))
                }
                Button(onClick = {
                    when {
                        priorityInput.toIntOrNull() == null ->
                            toaster.show("优先级需要是整数", type = ToastType.Error)
                        injection.position == InjectionPosition.AT_DEPTH &&
                            (injectDepthInput.toIntOrNull() ?: 0) < 1 ->
                            toaster.show("注入深度需要是大于 0 的整数", type = ToastType.Error)
                        else -> onConfirm()
                    }
                }) {
                    Text(stringResource(R.string.prompt_page_confirm))
                }
            }
        }
    }
}

@Composable
private fun InjectionPositionSelector(
    position: InjectionPosition,
    onSelect: (InjectionPosition) -> Unit
) {
    Select(
        options = InjectionPosition.entries,
        selectedOption = position,
        onOptionSelected = onSelect,
        optionToString = { getPositionLabel(it) },
        modifier = Modifier.fillMaxWidth()
    )
}

private fun InjectionPosition.usesStandaloneMessage(): Boolean = when (this) {
    InjectionPosition.BEFORE_SYSTEM_PROMPT,
    InjectionPosition.AFTER_SYSTEM_PROMPT -> false

    InjectionPosition.TOP_OF_CHAT,
    InjectionPosition.BOTTOM_OF_CHAT,
    InjectionPosition.AT_DEPTH -> true
}

@Composable
private fun getPositionLabel(position: InjectionPosition): String = when (position) {
    InjectionPosition.BEFORE_SYSTEM_PROMPT -> stringResource(R.string.prompt_page_position_before_system)
    InjectionPosition.AFTER_SYSTEM_PROMPT -> stringResource(R.string.prompt_page_position_after_system)
    InjectionPosition.TOP_OF_CHAT -> stringResource(R.string.prompt_page_position_top_of_chat)
    InjectionPosition.BOTTOM_OF_CHAT -> stringResource(R.string.prompt_page_position_bottom_of_chat)
    InjectionPosition.AT_DEPTH -> stringResource(R.string.prompt_page_position_at_depth)
}

@Composable
private fun InjectionRoleSelector(
    role: MessageRole,
    onSelect: (MessageRole) -> Unit,
    options: List<MessageRole> = listOf(MessageRole.USER, MessageRole.ASSISTANT),
    containerColor: Color = MaterialTheme.colorScheme.surfaceContainerHigh,
) {
    ConnectedChoiceButtons(
        options = options,
        selected = role,
        onSelect = onSelect,
        containerColor = containerColor,
    ) { option, selected ->
        ConnectedChoiceLabel(text = getRoleLabel(option), selected = selected)
    }
}

@Composable
private fun getRoleLabel(role: MessageRole): String = when (role) {
    MessageRole.USER -> stringResource(R.string.prompt_page_role_user)
    MessageRole.ASSISTANT -> stringResource(R.string.prompt_page_role_assistant)
    else -> stringResource(R.string.prompt_page_role_system)
}


// ==================== Lorebook Tab ====================

@Composable
private fun LorebookTab(
    lorebooks: List<Lorebook>,
    worldInfoSetting: WorldInfoSetting,
    onUpdate: (List<Lorebook>) -> Unit,
    onUpdateWorldInfoSetting: (WorldInfoSetting) -> Unit,
) {
    var expanded by rememberSaveable { mutableStateOf(true) }
    var showWorldInfoSetting by remember { mutableStateOf(false) }
    val lazyListState = rememberLazyListState()
    val toaster = LocalToaster.current
    val currentLorebooks by rememberUpdatedState(lorebooks)
    val reorderableState = rememberReorderableLazyListState(lazyListState) { from, to ->
        val newList = lorebooks.toMutableList()
        val item = newList.removeAt(from.index)
        newList.add(to.index, item)
        onUpdate(newList)
    }
    val editState = useEditState<Lorebook> { edited ->
        val index = lorebooks.indexOfFirst { it.id == edited.id }
        if (index >= 0) {
            onUpdate(lorebooks.toMutableList().apply { set(index, edited) })
        } else {
            onUpdate(lorebooks + edited)
        }
    }
    val importSuccessMsg = stringResource(R.string.export_import_success)
    val importFailedMsg = stringResource(R.string.export_import_failed)
    val importUnsupportedMsg = stringResource(R.string.prompt_page_import_not_sillytavern)
    val importer = rememberImporter(LorebookSerializer) { result ->
        result.onSuccess { imported ->
            onUpdate(currentLorebooks + imported)
            toaster.show(importSuccessMsg)
        }.onFailure { error ->
            if (error is UnsupportedWorldInfoException) {
                toaster.show(importUnsupportedMsg)
            } else {
                toaster.show(importFailedMsg.format(error.message))
            }
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        if (lorebooks.isEmpty()) {
            ExtensionEmptyState(
                message = stringResource(R.string.prompt_page_lorebook_empty),
                description = stringResource(R.string.prompt_page_empty_hint),
                icon = HugeIcons.Book01,
            )
        } else {
            LazyColumn(
                modifier = Modifier
                    .fillMaxSize()
                    .floatingToolbarVerticalNestedScroll(
                        expanded = expanded,
                        onExpand = { expanded = true },
                        onCollapse = { expanded = false }
                    ),
                contentPadding = PaddingValues(start = 16.dp, top = 8.dp, end = 16.dp, bottom = 128.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                state = lazyListState
            ) {
                items(lorebooks, key = { it.id }) { book ->
                    ReorderableItem(
                        state = reorderableState,
                        key = book.id
                    ) { isDragging ->
                        LorebookCard(
                            book = book,
                            modifier = longPressReorder(isDragging),
                            onEdit = { editState.open(book) },
                            onDelete = { onUpdate(lorebooks - book) }
                        )
                    }
                }
            }
        }

        HorizontalFloatingToolbar(
            expanded = expanded,
            colors = CustomColors.floatingToolbarColors,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .offset(y = -ScreenOffset),
            leadingContent = {
                IconButton(onClick = { showWorldInfoSetting = true }) {
                    Icon(HugeIcons.Settings03, stringResource(R.string.prompt_page_world_info_setting))
                }
                IconButton(onClick = { importer.importFromFile() }) {
                    Icon(HugeIcons.FileImport, null)
                }
            },
        ) {
            Button(onClick = { editState.open(Lorebook()) }) {
                Row(
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(HugeIcons.Add01, null)
                    AnimatedVisibility(expanded) {
                        Row {
                            Spacer(modifier = Modifier.size(8.dp))
                            Text(stringResource(R.string.prompt_page_add_lorebook))
                        }
                    }
                }
            }
        }
    }

    if (editState.isEditing) {
        editState.currentState?.let { state ->
            LorebookEditSheet(
                book = state,
                onDismiss = { editState.dismiss() },
                onConfirm = { editState.confirm() },
                onEdit = { editState.currentState = it }
            )
        }
    }

    if (showWorldInfoSetting) {
        WorldInfoSettingSheet(
            setting = worldInfoSetting,
            onDismiss = { showWorldInfoSetting = false },
            onConfirm = { showWorldInfoSetting = false },
            onEdit = onUpdateWorldInfoSetting,
        )
    }
}

@Composable
private fun WorldInfoSettingSheet(
    setting: WorldInfoSetting,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit,
    onEdit: (WorldInfoSetting) -> Unit,
) {
    var scanDepthInput by remember { mutableStateOf(setting.scanDepth.toString()) }
    var maxRecursionStepsInput by remember { mutableStateOf(setting.maxRecursionSteps.toString()) }
    val toaster = LocalToaster.current
    val invalidScanDepth = stringResource(R.string.prompt_page_scan_depth_invalid)
    val invalidRecursionSteps = stringResource(R.string.prompt_page_recursion_steps_invalid)

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberBottomSheetState(initialValue = SheetValue.Hidden, enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded)),
        sheetGesturesEnabled = false,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.9f)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            Text(
                text = stringResource(R.string.prompt_page_world_info_setting),
                style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.align(Alignment.CenterHorizontally)
            )

            Column(
                modifier = Modifier
                    .weight(1f)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(16.dp)
            ) {
                OutlinedTextField(
                    value = scanDepthInput,
                    onValueChange = { scanDepthInput = it },
                    label = { Text(stringResource(R.string.prompt_page_scan_depth)) },
                    supportingText = { Text(stringResource(R.string.prompt_page_scan_depth_desc)) },
                    modifier = Modifier.fillMaxWidth(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                )

                FormItem(
                    label = { Text(stringResource(R.string.prompt_page_recursive)) },
                    description = { Text(stringResource(R.string.prompt_page_recursive_desc)) },
                    tail = {
                        Switch(
                            checked = setting.recursive,
                            onCheckedChange = { onEdit(setting.copy(recursive = it)) }
                        )
                    }
                )

                OutlinedTextField(
                    value = maxRecursionStepsInput,
                    onValueChange = { maxRecursionStepsInput = it },
                    label = { Text(stringResource(R.string.prompt_page_max_recursion_steps)) },
                    modifier = Modifier.fillMaxWidth(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                )

                FormItem(
                    label = { Text(stringResource(R.string.prompt_page_case_sensitive)) },
                    tail = {
                        Switch(
                            checked = setting.caseSensitive,
                            onCheckedChange = { onEdit(setting.copy(caseSensitive = it)) }
                        )
                    }
                )

                FormItem(
                    label = { Text(stringResource(R.string.prompt_page_match_whole_words)) },
                    tail = {
                        Switch(
                            checked = setting.matchWholeWords,
                            onCheckedChange = { onEdit(setting.copy(matchWholeWords = it)) }
                        )
                    }
                )

                FormItem(
                    label = { Text(stringResource(R.string.prompt_page_include_names)) },
                    description = { Text(stringResource(R.string.prompt_page_include_names_desc)) },
                    tail = {
                        Switch(
                            checked = setting.includeNames,
                            onCheckedChange = { onEdit(setting.copy(includeNames = it)) }
                        )
                    }
                )

                FormItem(
                    label = { Text(stringResource(R.string.prompt_page_use_group_scoring)) },
                    tail = {
                        Switch(
                            checked = setting.useGroupScoring,
                            onCheckedChange = { onEdit(setting.copy(useGroupScoring = it)) }
                        )
                    }
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)
            ) {
                TextButton(onClick = onDismiss) {
                    Text(stringResource(R.string.prompt_page_cancel))
                }
                Button(onClick = {
                    val scanDepth = scanDepthInput.toIntOrNull()
                    val maxRecursionSteps = maxRecursionStepsInput.toIntOrNull()
                    when {
                        scanDepth == null || scanDepth < 0 ->
                            toaster.show(invalidScanDepth, type = ToastType.Error)
                        maxRecursionSteps == null || maxRecursionSteps < 0 ->
                            toaster.show(invalidRecursionSteps, type = ToastType.Error)
                        else -> {
                            onEdit(setting.copy(scanDepth = scanDepth, maxRecursionSteps = maxRecursionSteps))
                            onConfirm()
                        }
                    }
                }) {
                    Text(stringResource(R.string.prompt_page_confirm))
                }
            }
        }
    }
}

@Composable
private fun LorebookCard(
    book: Lorebook,
    modifier: Modifier = Modifier,
    onEdit: () -> Unit,
    onDelete: () -> Unit
) {
    var showExportDialog by remember { mutableStateOf(false) }
    var showDeleteDialog by remember { mutableStateOf(false) }
    val exporter = rememberExporter(book, LorebookSerializer)

    Card(
        onClick = onEdit,
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(
            containerColor = CustomColors.listItemColors.containerColor
        )
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 16.dp, top = 12.dp, end = 4.dp, bottom = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            // 停用的条目图标褪成中性色
            CardGroupIcon(
                icon = HugeIcons.Book01,
                containerColor = if (book.enabled) {
                    MaterialTheme.colorScheme.tertiaryContainer
                } else {
                    MaterialTheme.colorScheme.surfaceContainerHighest
                },
                contentColor = if (book.enabled) {
                    MaterialTheme.colorScheme.onTertiaryContainer
                } else {
                    MaterialTheme.colorScheme.onSurfaceVariant
                },
            )
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Text(
                    text = book.name.ifEmpty { stringResource(R.string.prompt_page_unnamed_lorebook) },
                    style = MaterialTheme.typography.titleMediumEmphasized,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                if (book.description.isNotEmpty()) {
                    Text(
                        text = book.description,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Tag(type = TagType.INFO) {
                        Text(
                            stringResource(
                                R.string.prompt_page_entries_count_format,
                                book.entries.size
                            )
                        )
                    }
                    if (!book.enabled) {
                        Tag(type = TagType.WARNING) {
                            Text(stringResource(R.string.prompt_page_disabled))
                        }
                    }
                }
            }
            ItemActionMenu(
                actions = listOf(
                    ItemAction(
                        text = stringResource(R.string.export_title),
                        icon = HugeIcons.Share03,
                        onClick = { showExportDialog = true },
                    ),
                    ItemAction(
                        text = stringResource(R.string.prompt_page_delete),
                        icon = HugeIcons.Delete01,
                        destructive = true,
                        onClick = { showDeleteDialog = true },
                    ),
                )
            )
        }
    }

    RikkaConfirmDialog(
        show = showDeleteDialog,
        title = stringResource(R.string.confirm_delete),
        confirmText = stringResource(R.string.delete),
        dismissText = stringResource(R.string.cancel),
        onConfirm = {
            showDeleteDialog = false
            onDelete()
        },
        onDismiss = { showDeleteDialog = false },
    ) {
        Text(stringResource(R.string.common_delete_confirm_message, book.name))
    }

    if (showExportDialog) {
        ExportDialog(
            exporter = exporter,
            onDismiss = { showExportDialog = false }
        )
    }
}

@Composable
private fun LorebookEditSheet(
    book: Lorebook,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit,
    onEdit: (Lorebook) -> Unit
) {
    val sheetState = rememberBottomSheetState(initialValue = SheetValue.Hidden, enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded))
    val scope = rememberCoroutineScope()
    val entryEditState = useEditState<LorebookEntry> { edited ->
        val index = book.entries.indexOfFirst { it.id == edited.id }
        if (index >= 0) {
            onEdit(book.copy(entries = book.entries.toMutableList().apply { set(index, edited) }))
        } else {
            onEdit(book.copy(entries = book.entries + edited))
        }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        sheetGesturesEnabled = false,
        dragHandle = {
            IconButton(onClick = {
                scope.launch {
                    sheetState.hide()
                    onDismiss()
                }
            }) {
                Icon(HugeIcons.ArrowDown01, null)
            }
        }
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.95f)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            Text(
                text = stringResource(R.string.prompt_page_edit_lorebook),
                style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.align(Alignment.CenterHorizontally)
            )

            Column(
                modifier = Modifier
                    .weight(1f)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(16.dp)
            ) {
                OutlinedTextField(
                    value = book.name,
                    onValueChange = { onEdit(book.copy(name = it)) },
                    label = { Text(stringResource(R.string.prompt_page_name)) },
                    modifier = Modifier.fillMaxWidth()
                )

                OutlinedTextField(
                    value = book.description,
                    onValueChange = { onEdit(book.copy(description = it)) },
                    label = { Text(stringResource(R.string.prompt_page_description)) },
                    modifier = Modifier.fillMaxWidth()
                )

                FormItem(
                    label = { Text(stringResource(R.string.prompt_page_enabled)) },
                    tail = {
                        Switch(
                            checked = book.enabled,
                            onCheckedChange = { onEdit(book.copy(enabled = it)) }
                        )
                    }
                )

                // 条目列表
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        stringResource(R.string.prompt_page_entries_format, book.entries.size),
                        style = MaterialTheme.typography.titleSmall
                    )
                    FilledTonalIconButton(onClick = {
                        // uid 是条目在世界书里的编号，导出给酒馆时用它作键，新条目接着现有编号往后排
                        entryEditState.open(LorebookEntry(uid = (book.entries.maxOfOrNull { it.uid } ?: -1) + 1))
                    }) {
                        Icon(HugeIcons.Add01, stringResource(R.string.prompt_page_add_entry))
                    }
                }

                ReorderableColumn(
                    list = book.entries,
                    onSettle = { fromIndex, toIndex ->
                        val entries = book.entries.toMutableList().apply {
                            add(toIndex, removeAt(fromIndex))
                        }
                        onEdit(book.copy(entries = entries))
                    },
                    verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap),
                ) { index, entry, isDragging ->
                    key(entry.id) {
                        ReorderableItem {
                            LorebookEntryCard(
                                entry = entry,
                                shape = cardGroupItemShape(index, book.entries.size),
                                modifier = longPressReorder(
                                    isDragging = isDragging,
                                    enabled = book.entries.size > 1,
                                ),
                                onEdit = { entryEditState.open(entry) },
                                onDelete = {
                                    onEdit(book.copy(entries = book.entries - entry))
                                }
                            )
                        }
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)
            ) {
                TextButton(onClick = onDismiss) {
                    Text(stringResource(R.string.prompt_page_cancel))
                }
                Button(onClick = onConfirm) {
                    Text(stringResource(R.string.prompt_page_confirm))
                }
            }
        }
    }

    if (entryEditState.isEditing) {
        entryEditState.currentState?.let { state ->
            LorebookEntryEditDialog(
                entry = state,
                onDismiss = { entryEditState.dismiss() },
                onConfirm = { entryEditState.confirm() },
                onEdit = { entryEditState.currentState = it }
            )
        }
    }
}

@Composable
private fun LorebookEntryCard(
    entry: LorebookEntry,
    shape: Shape,
    modifier: Modifier = Modifier,
    onEdit: () -> Unit,
    onDelete: () -> Unit
) {
    Surface(
        onClick = onEdit,
        modifier = modifier.fillMaxWidth(),
        shape = shape,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 16.dp, top = 12.dp, end = 4.dp, bottom = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Text(
                    // 和酒馆一样，没有备注时用第一个关键词当标题
                    text = entry.comment.ifEmpty { entry.key.firstOrNull().orEmpty() }
                        .ifEmpty { stringResource(R.string.prompt_page_unnamed_entry) },
                    style = MaterialTheme.typography.bodyLarge,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                if (entry.key.isNotEmpty()) {
                    Text(
                        text = stringResource(R.string.prompt_page_keywords_format, entry.key.joinToString(", ")),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                if (entry.disable) {
                    Tag(type = TagType.WARNING) {
                        Text(stringResource(R.string.prompt_page_disabled))
                    }
                }
            }
            ItemActionMenu(
                actions = listOf(
                    ItemAction(
                        text = stringResource(R.string.prompt_page_delete),
                        icon = HugeIcons.Delete01,
                        destructive = true,
                        onClick = onDelete,
                    ),
                )
            )
        }
    }
}

@Composable
private fun WorldInfoPositionSelector(
    position: Int,
    onSelect: (Int) -> Unit,
) {
    Select(
        options = WORLD_INFO_POSITIONS,
        selectedOption = position,
        onOptionSelected = onSelect,
        optionToString = { getPositionLabel(it) },
        modifier = Modifier.fillMaxWidth()
    )
}

private val WORLD_INFO_POSITIONS = listOf(
    WorldInfoPosition.BEFORE_CHAR,
    WorldInfoPosition.AFTER_CHAR,
    WorldInfoPosition.BEFORE_AUTHOR_NOTE,
    WorldInfoPosition.AFTER_AUTHOR_NOTE,
    WorldInfoPosition.AT_DEPTH,
    WorldInfoPosition.BEFORE_EXAMPLES,
    WorldInfoPosition.AFTER_EXAMPLES,
    WorldInfoPosition.OUTLET,
)

@Composable
private fun getPositionLabel(position: Int): String = when (position) {
    WorldInfoPosition.BEFORE_CHAR -> stringResource(R.string.prompt_page_position_before_char)
    WorldInfoPosition.AFTER_CHAR -> stringResource(R.string.prompt_page_position_after_char)
    WorldInfoPosition.BEFORE_AUTHOR_NOTE -> stringResource(R.string.prompt_page_position_before_author_note)
    WorldInfoPosition.AFTER_AUTHOR_NOTE -> stringResource(R.string.prompt_page_position_after_author_note)
    WorldInfoPosition.AT_DEPTH -> stringResource(R.string.prompt_page_position_at_depth)
    WorldInfoPosition.BEFORE_EXAMPLES -> stringResource(R.string.prompt_page_position_before_examples)
    WorldInfoPosition.AFTER_EXAMPLES -> stringResource(R.string.prompt_page_position_after_examples)
    else -> stringResource(R.string.prompt_page_position_outlet)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun KeywordEditor(
    label: String,
    keywords: List<String>,
    onAdd: (String) -> Unit,
    onRemove: (Int) -> Unit,
) {
    var input by remember { mutableStateOf("") }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(label, style = MaterialTheme.typography.titleSmall)
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            keywords.forEachIndexed { index, keyword ->
                InputChip(
                    selected = false,
                    onClick = {},
                    label = { Text(keyword) },
                    trailingIcon = {
                        IconButton(
                            onClick = { onRemove(index) },
                            modifier = Modifier.size(16.dp)
                        ) {
                            Icon(HugeIcons.Cancel01, null, modifier = Modifier.size(12.dp))
                        }
                    }
                )
            }
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            OutlinedTextField(
                value = input,
                onValueChange = { input = it },
                label = { Text(stringResource(R.string.prompt_page_new_keyword)) },
                modifier = Modifier.weight(1f),
                singleLine = true
            )
            IconButton(
                onClick = {
                    if (input.isNotBlank()) {
                        onAdd(input.trim())
                        input = ""
                    }
                }
            ) {
                Icon(HugeIcons.Add01, stringResource(R.string.prompt_page_add))
            }
        }
    }
}

/** 三态开关：跟随全局设置、开启、关闭 */
@Composable
private fun TriStateFormItem(
    label: String,
    value: Boolean?,
    onSelect: (Boolean?) -> Unit,
) {
    val followGlobal = stringResource(R.string.prompt_page_follow_global)
    val on = stringResource(R.string.prompt_page_on)
    val off = stringResource(R.string.prompt_page_off)
    FormItem(
        label = { Text(label) },
        tail = {
            Select(
                options = listOf<Boolean?>(null, true, false),
                selectedOption = value,
                onOptionSelected = onSelect,
                optionToString = {
                    when (it) {
                        null -> followGlobal
                        true -> on
                        false -> off
                    }
                },
                modifier = Modifier.width(180.dp),
            )
        }
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun LorebookEntryEditDialog(
    entry: LorebookEntry,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit,
    onEdit: (LorebookEntry) -> Unit
) {
    var orderInput by remember(entry.id) { mutableStateOf(entry.order.toString()) }
    var depthInput by remember(entry.id) { mutableStateOf(entry.depth.toString()) }
    var probabilityInput by remember(entry.id) { mutableStateOf(entry.probability.toString()) }
    var groupWeightInput by remember(entry.id) { mutableStateOf(entry.groupWeight.toString()) }
    var scanDepthInput by remember(entry.id) { mutableStateOf(entry.scanDepth?.toString().orEmpty()) }
    var delayInput by remember(entry.id) { mutableStateOf(entry.delay?.toString().orEmpty()) }
    val toaster = LocalToaster.current
    val invalidOrder = stringResource(R.string.prompt_page_order_invalid)
    val invalidDepth = stringResource(R.string.prompt_page_depth_invalid)
    val invalidProbability = stringResource(R.string.prompt_page_probability_invalid)
    val invalidScanDepth = stringResource(R.string.prompt_page_scan_depth_invalid)
    val invalidGroupWeight = stringResource(R.string.prompt_page_group_weight_invalid)
    val invalidDelay = stringResource(R.string.prompt_page_delay_invalid)

    // 数字输入先留在输入框里，确认时再统一校验、写回条目
    fun confirm() {
        val order = orderInput.toIntOrNull()
        val depth = depthInput.toIntOrNull()
        val probability = probabilityInput.toIntOrNull()
        val groupWeight = groupWeightInput.toIntOrNull()
        // 扫描深度和延迟留空表示不单独设置
        val scanDepth = scanDepthInput.trim().takeIf { it.isNotEmpty() }?.toIntOrNull()
        val delay = delayInput.trim().takeIf { it.isNotEmpty() }?.toIntOrNull()
        val hasScanDepth = scanDepthInput.isNotBlank()
        val hasDelay = delayInput.isNotBlank()

        when {
            order == null -> toaster.show(invalidOrder, type = ToastType.Error)
            entry.position == WorldInfoPosition.AT_DEPTH && (depth == null || depth < 0) ->
                toaster.show(invalidDepth, type = ToastType.Error)
            entry.useProbability && (probability == null || probability !in 0..100) ->
                toaster.show(invalidProbability, type = ToastType.Error)
            hasScanDepth && (scanDepth == null || scanDepth < 0) ->
                toaster.show(invalidScanDepth, type = ToastType.Error)
            hasDelay && (delay == null || delay < 0) -> toaster.show(invalidDelay, type = ToastType.Error)
            groupWeight == null || groupWeight < 0 -> toaster.show(invalidGroupWeight, type = ToastType.Error)
            else -> {
                onEdit(
                    entry.copy(
                        order = order,
                        depth = entry.depth.takeIf { entry.position != WorldInfoPosition.AT_DEPTH } ?: depth!!,
                        probability = probability ?: entry.probability,
                        groupWeight = groupWeight,
                        scanDepth = if (hasScanDepth) scanDepth else null,
                        delay = if (hasDelay) delay else null,
                    )
                )
                onConfirm()
            }
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.prompt_page_edit_entry)) },
        text = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .imePadding(),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                OutlinedTextField(
                    value = entry.comment,
                    onValueChange = { onEdit(entry.copy(comment = it)) },
                    label = { Text(stringResource(R.string.prompt_page_entry_comment)) },
                    modifier = Modifier.fillMaxWidth()
                )

                FormItem(
                    label = { Text(stringResource(R.string.prompt_page_enabled)) },
                    tail = {
                        Switch(
                            checked = !entry.disable,
                            onCheckedChange = { onEdit(entry.copy(disable = !it)) }
                        )
                    }
                )

                Text(stringResource(R.string.prompt_page_keywords_hint), style = MaterialTheme.typography.bodySmall)
                KeywordEditor(
                    label = stringResource(R.string.prompt_page_keywords_label),
                    keywords = entry.key,
                    onAdd = { onEdit(entry.copy(key = entry.key + it)) },
                    onRemove = { index -> onEdit(entry.copy(key = entry.key.filterIndexed { i, _ -> i != index })) },
                )
                KeywordEditor(
                    label = stringResource(R.string.prompt_page_secondary_keywords),
                    keywords = entry.keysecondary,
                    onAdd = { onEdit(entry.copy(keysecondary = entry.keysecondary + it)) },
                    onRemove = { index -> onEdit(entry.copy(keysecondary = entry.keysecondary.filterIndexed { i, _ -> i != index })) },
                )

                val andAny = stringResource(R.string.prompt_page_logic_and_any)
                val notAll = stringResource(R.string.prompt_page_logic_not_all)
                val notAny = stringResource(R.string.prompt_page_logic_not_any)
                val andAll = stringResource(R.string.prompt_page_logic_and_all)
                Text(stringResource(R.string.prompt_page_secondary_logic), style = MaterialTheme.typography.titleSmall)
                Select(
                    options = listOf(
                        WorldInfoLogic.AND_ANY,
                        WorldInfoLogic.NOT_ALL,
                        WorldInfoLogic.NOT_ANY,
                        WorldInfoLogic.AND_ALL,
                    ),
                    selectedOption = entry.selectiveLogic,
                    onOptionSelected = { onEdit(entry.copy(selectiveLogic = it)) },
                    optionToString = {
                        when (it) {
                            WorldInfoLogic.NOT_ALL -> notAll
                            WorldInfoLogic.NOT_ANY -> notAny
                            WorldInfoLogic.AND_ALL -> andAll
                            else -> andAny
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                )

                FormItem(
                    label = { Text(stringResource(R.string.prompt_page_constant_active)) },
                    description = { Text(stringResource(R.string.prompt_page_constant_active_desc)) },
                    tail = {
                        Switch(
                            checked = entry.constant,
                            onCheckedChange = { onEdit(entry.copy(constant = it)) }
                        )
                    }
                )

                Text(
                    stringResource(R.string.prompt_page_injection_position),
                    style = MaterialTheme.typography.titleSmall
                )
                WorldInfoPositionSelector(
                    position = entry.position,
                    onSelect = { onEdit(entry.copy(position = it)) },
                )

                AnimatedVisibility(visible = entry.position == WorldInfoPosition.AT_DEPTH) {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        OutlinedTextField(
                            value = depthInput,
                            onValueChange = { depthInput = it },
                            label = { Text(stringResource(R.string.prompt_page_inject_depth)) },
                            supportingText = { Text(stringResource(R.string.prompt_page_depth_desc)) },
                            modifier = Modifier.fillMaxWidth(),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            singleLine = true,
                        )
                        Text(
                            stringResource(R.string.prompt_page_injection_role),
                            style = MaterialTheme.typography.titleSmall
                        )
                        InjectionRoleSelector(
                            role = entry.role,
                            onSelect = { onEdit(entry.copy(role = it)) },
                            options = listOf(MessageRole.SYSTEM, MessageRole.USER, MessageRole.ASSISTANT),
                            // 对话框底色和默认的按钮底色一样，换一个能分开的
                            containerColor = MaterialTheme.colorScheme.surfaceBright,
                        )
                    }
                }

                AnimatedVisibility(visible = entry.position == WorldInfoPosition.OUTLET) {
                    OutlinedTextField(
                        value = entry.outletName,
                        onValueChange = { onEdit(entry.copy(outletName = it)) },
                        label = { Text(stringResource(R.string.prompt_page_outlet_name)) },
                        supportingText = { Text(stringResource(R.string.prompt_page_outlet_name_desc)) },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true,
                    )
                }

                OutlinedTextField(
                    value = orderInput,
                    onValueChange = { orderInput = it },
                    label = { Text(stringResource(R.string.prompt_page_order)) },
                    modifier = Modifier.fillMaxWidth(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                )

                FormItem(
                    label = { Text(stringResource(R.string.prompt_page_use_probability)) },
                    tail = {
                        Switch(
                            checked = entry.useProbability,
                            onCheckedChange = { onEdit(entry.copy(useProbability = it)) }
                        )
                    }
                )
                AnimatedVisibility(visible = entry.useProbability) {
                    OutlinedTextField(
                        value = probabilityInput,
                        onValueChange = { probabilityInput = it },
                        label = { Text(stringResource(R.string.prompt_page_probability)) },
                        modifier = Modifier.fillMaxWidth(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        singleLine = true,
                    )
                }

                OutlinedTextField(
                    value = scanDepthInput,
                    onValueChange = { scanDepthInput = it },
                    label = { Text(stringResource(R.string.prompt_page_scan_depth)) },
                    supportingText = { Text(stringResource(R.string.prompt_page_scan_depth_global_desc)) },
                    modifier = Modifier.fillMaxWidth(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                )

                TriStateFormItem(
                    label = stringResource(R.string.prompt_page_case_sensitive),
                    value = entry.caseSensitive,
                    onSelect = { onEdit(entry.copy(caseSensitive = it)) },
                )
                TriStateFormItem(
                    label = stringResource(R.string.prompt_page_match_whole_words),
                    value = entry.matchWholeWords,
                    onSelect = { onEdit(entry.copy(matchWholeWords = it)) },
                )

                OutlinedTextField(
                    value = entry.group,
                    onValueChange = { onEdit(entry.copy(group = it)) },
                    label = { Text(stringResource(R.string.prompt_page_group)) },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                )
                AnimatedVisibility(visible = entry.group.isNotEmpty()) {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        OutlinedTextField(
                            value = groupWeightInput,
                            onValueChange = { groupWeightInput = it },
                            label = { Text(stringResource(R.string.prompt_page_group_weight)) },
                            modifier = Modifier.fillMaxWidth(),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            singleLine = true,
                        )
                        FormItem(
                            label = { Text(stringResource(R.string.prompt_page_group_override)) },
                            tail = {
                                Switch(
                                    checked = entry.groupOverride,
                                    onCheckedChange = { onEdit(entry.copy(groupOverride = it)) }
                                )
                            }
                        )
                        TriStateFormItem(
                            label = stringResource(R.string.prompt_page_use_group_scoring),
                            value = entry.useGroupScoring,
                            onSelect = { onEdit(entry.copy(useGroupScoring = it)) },
                        )
                    }
                }

                FormItem(
                    label = { Text(stringResource(R.string.prompt_page_exclude_recursion)) },
                    tail = {
                        Switch(
                            checked = entry.excludeRecursion,
                            onCheckedChange = { onEdit(entry.copy(excludeRecursion = it)) }
                        )
                    }
                )
                FormItem(
                    label = { Text(stringResource(R.string.prompt_page_prevent_recursion)) },
                    tail = {
                        Switch(
                            checked = entry.preventRecursion,
                            onCheckedChange = { onEdit(entry.copy(preventRecursion = it)) }
                        )
                    }
                )

                OutlinedTextField(
                    value = delayInput,
                    onValueChange = { delayInput = it },
                    label = { Text(stringResource(R.string.prompt_page_delay)) },
                    supportingText = { Text(stringResource(R.string.prompt_page_delay_desc)) },
                    modifier = Modifier.fillMaxWidth(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                )

                OutlinedTextField(
                    value = entry.content,
                    onValueChange = { onEdit(entry.copy(content = it)) },
                    label = { Text(stringResource(R.string.prompt_page_injection_content)) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(150.dp),
                    minLines = 4,
                )
            }
        },
        confirmButton = {
            TextButton(onClick = { confirm() }) {
                Text(stringResource(R.string.prompt_page_confirm))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.prompt_page_cancel))
            }
        }
    )
}
