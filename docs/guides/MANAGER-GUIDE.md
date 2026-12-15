# Branch Manager Guide

## Your menu

- **Dashboard**: today's numbers for your branch.
- **Collections**: loans, payments and actions taken. The weekly upload is here.
- **Members**: member details.
- **Collection History**: each collector's work.
- **Accounts**: create collector accounts.
- **Reports**: summaries you can export.

## Upload the weekly overdue list

1. Open **Collections** and select **Import CSV**.
2. Choose the branch's complete list (Excel or CSV).
3. Check the summary, then select **Confirm Import**.

Loans that are not in the file move to **Settled Accounts**.

### The file is checked before it is saved

The summary shows **Ready to import**, **Conflicts**, **Errors** and **Warnings**:

- **Error**: the row can't be imported, for example a blank member code, a bad date, an amount that is not a number,
  a loan account listed twice, or a member who is not in the master list of members.
- **Conflict**: the row disagrees with the master list, for example a different member name.
- **Warning**: the row is imported, but something looks wrong (the total doesn't add up, PAR age is 0 on a matured loan,
  the member is resigned).

Rows with errors or conflicts are not imported. They are listed in **Collections > Upload Issues**, where you can:

- **Use master list name**: import a name conflict with the name in the master list.
- **Check again**: after the master list or the loan system is fixed, check the row and import it if it passes.
- **Ignore**: leave the row out, with a reason. You can reopen it later.

Your next upload replaces the issues still open from the last one.

The master list of members is uploaded by a Super Admin on **Members > Master List** (CIF Key, Member Name, Branch,
Status). Until your branch has one, uploads are not checked against it.

## Check the branch every day

- The **Dashboard** shows collections today, overdue accounts and accounts due soon.
- On **Overdue accounts**, select **View all** to see every past-due account.

## Review a collector

1. Open **Collection History** and select a collector.
2. Use **Filters** to pick dates, or *Payments* or *Actions Taken*.
3. Select an entry to see its receipt photo.

## Reports

Open **Reports**, pick the dates (and a collector if you want one), then select **Export** for Excel or PDF.

## Accounts

Select **Add Collector** to create an account. Ask a Super Admin to reset a password or delete an account.
