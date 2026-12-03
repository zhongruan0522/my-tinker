package me.rerere.rikkahub.data.db.migrations

import androidx.room.DeleteColumn
import androidx.room.migration.AutoMigrationSpec

@DeleteColumn.Entries(
    DeleteColumn(tableName = "ConversationEntity", columnName = "suggestions")
)
class Migration_34_35 : AutoMigrationSpec
