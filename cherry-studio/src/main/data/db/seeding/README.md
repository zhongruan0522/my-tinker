# Seeding

Database seeding system for populating initial/builtin data on app startup.

## Adding a Seeder

To add a new seeder:
1. Create a synchronous class implementing `ISeeder` in `seeders/`
2. Add it to the `seeders` array in `seederRegistry.ts`
