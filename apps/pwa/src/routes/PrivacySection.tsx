import type { ReactNode } from 'react'
import { Anchor, Container, List, Stack, Text, Title } from '@mantine/core'
import { Logo } from '../components/Logo'

const CONTACT_EMAIL = 'privacy@willsawyerrrr.dev'
const EFFECTIVE_DATE = '1 January 2027'

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Stack component="section" gap="xs">
      <Title order={2} size="h4">
        {title}
      </Title>
      {children}
    </Stack>
  )
}

function ContactLink() {
  return <Anchor href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</Anchor>
}

/** The public privacy policy, readable without signing in. */
export function PrivacySection() {
  return (
    <Container component="main" size="sm" py="xl">
      <Stack gap="xl">
        <Stack gap="xs">
          <Logo variant="lockup" size={40} />
          <Title order={1}>Privacy policy</Title>
          <Text c="dimmed">Effective {EFFECTIVE_DATE}</Text>
          <Text>
            Nest is a household budgeting app run by William Sawyer, an individual developer in
            Australia. This policy explains what Nest collects, why, who receives it and what you
            can do about it. Nest handles personal information in line with the Australian Privacy
            Principles.
          </Text>
          <Text>
            Nest doesn’t sell your information, show advertising or use advertising trackers.
          </Text>
        </Stack>

        <Section title="What Nest collects">
          <List spacing="xs">
            <List.Item>
              <b>Sign-in details:</b> your name, email address and account identifier from Google.
            </List.Item>
            <List.Item>
              <b>What you enter:</b> your date of birth, income, tax, HELP debt, super, deductions,
              investments, budgets, goals, gifts, wishlist and notes.
            </List.Item>
            <List.Item>
              <b>Documents you upload:</b> payslips, receipts and broker statements, and the details
              read from them. These can contain other information, such as your address, bank
              details or tax file number. Nest doesn’t ask for or use your tax file number; cover it
              before uploading a document that shows it. If you upload one by mistake, email us and
              we’ll delete our copy of the file. Anthropic normally deletes its copy within 30 days.
            </List.Item>
            <List.Item>
              <b>Bank information:</b> accounts and balances from the banks you connect. If you
              connect Up, Nest also collects your transactions, including their descriptions,
              messages, notes and the name of the person who made them.
            </List.Item>
            <List.Item>
              <b>Device and diagnostic information:</b> notification tokens, errors, performance
              measurements, pages visited and technical logs, which can include account identifiers
              and your IP address.
            </List.Item>
          </List>
          <Text>
            You may also give Nest information about other people, such as gift recipients, members
            of your household or a tax agent. Only do so if they would reasonably expect it.
          </Text>
        </Section>

        <Section title="Connecting a bank">
          <Text>
            Connecting a bank is optional, and Nest never sees your internet banking password. For
            Up, you give Nest a personal access token, which it stores encrypted.
          </Text>
          <Text>
            Other banks connect through <Anchor href="https://openfeed.au">openfeed</Anchor>, where
            you choose which accounts to share. openfeed sends Nest those accounts’ names, types,
            balances and partly hidden account numbers, but not their transactions, and handles your
            information under its own terms. Nest keeps a number’s last digits only to tell apart
            accounts with the same name, and stores the access openfeed gives it encrypted.
          </Text>
          <Text>
            Nest can’t move money. It uses bank information only to show your accounts, balances,
            spending, pay splits, goals and net worth, and to send alerts you turn on. With Up, it
            can also update a transaction’s category when you change it in Nest.
          </Text>
          <Text>
            You can disconnect a bank at any time in Settings, which stops new information arriving.
            Disconnecting Up doesn’t delete what Nest already holds. Email us to have that deleted.
          </Text>
          <Text>
            When you disconnect openfeed, or Nest finds you’ve stopped sharing there, Nest deletes
            the balances it received and any accounts your plan doesn’t use. Accounts your plan uses
            keep their name until you email us to delete them.
          </Text>
        </Section>

        <Section title="How Nest uses your information">
          <Text>
            Nest uses it to run the features you use, read the documents you upload, send
            notifications, keep the service secure and fix problems. It doesn’t use it for
            marketing.
          </Text>
        </Section>

        <Section title="Who can see it">
          <List spacing="xs">
            <List.Item>
              <b>Your household.</b> Other members can see and change your income, tax, super, HELP
              debt, deductions, payslips, investments and equity, including uploaded files, and
              joint accounts. If you link an account as your super, they can see its balance and
              transactions. They can see the names of your other personal everyday accounts, but not
              the balances or transactions of any other personal account. They can’t see your
              allowance items or gifts bought for them.
            </List.Item>
            <List.Item>
              <b>Anyone with an end-of-financial-year link you create.</b> It gives access to your
              whole household’s tax information without signing in, including names, dates of birth,
              payslips, receipts and some savings balances, and some records from other years. It
              expires after 7 days, and you can revoke it sooner.
            </List.Item>
            <List.Item>
              <b>Anyone with your calendar link.</b> It shows your household name and the names and
              dates of upcoming pay, goals and one-off items, without amounts. It doesn’t expire,
              but regenerating it stops the old link working.
            </List.Item>
            <List.Item>
              <b>AI assistants you connect.</b> An assistant you authorise can read and change
              information using your access, and its provider handles what it receives.
            </List.Item>
            <List.Item>
              <b>Nest’s operator.</b> The operator can access stored information when needed to run,
              secure or fix Nest, answer your request or comply with the law.
            </List.Item>
          </List>
        </Section>

        <Section title="Companies that help run Nest">
          <List spacing="xs">
            <List.Item>
              <b>Supabase</b> stores Nest’s database and files in Sydney.
            </List.Item>
            <List.Item>
              <b>Vercel</b> hosts the website and the connection for AI assistants.
            </List.Item>
            <List.Item>
              <b>Google</b> signs you in.
            </List.Item>
            <List.Item>
              <b>Anthropic</b> reads uploaded documents. It receives the whole file and, for
              deductions, the names of your deduction groups and the names and dates of payments in
              them. On supported Apple devices, receipts can be read on the device instead, though
              the file is still stored by Nest.
            </List.Item>
            <List.Item>
              <b>Apple, Google and other browser makers</b> deliver notifications, which can include
              shop names, amounts and balances.
            </List.Item>
            <List.Item>
              <b>Resend</b> emails the end-of-financial-year links you send.
            </List.Item>
            <List.Item>
              <b>Grafana</b> stores diagnostic information.
            </List.Item>
          </List>
          <Text>
            Some of these companies may handle information outside Australia, including in the
            United States.
          </Text>
        </Section>

        <Section title="Storage and security">
          <Text>
            Information is encrypted in transit, access rules separate each household’s records, and
            files are kept in private storage. No system is completely secure. If a data breach is
            likely to cause you serious harm, we’ll tell you, and the Office of the Australian
            Information Commissioner where the law requires it.
          </Text>
          <Text>
            Nest also stores information on your device to keep you signed in, remember preferences
            and show your data quickly. It may hold copies of recent financial information.
          </Text>
        </Section>

        <Section title="Keeping and deleting information">
          <Text>
            Nest keeps your information until you delete it or ask us to. To delete your account and
            data, email <ContactLink />. We’ll confirm it’s you, then delete it within 30 days
            unless the law requires us to keep it. Copies in backups and diagnostic logs are removed
            as they expire.
          </Text>
          <Text>
            If you leave a household, your own records move with you. Shared budgets, gifts and
            joint accounts stay with the household, and you take a copy of the joint accounts and
            their transactions.
          </Text>
          <Text>
            If you ask us to delete your account while you share a household, we’ll remove you from
            the household first, then delete your records and your copy of the joint accounts. What
            stays with the household isn’t deleted while other members use it, and can still include
            your name and joint transactions you made. Copies taken by members who have already left
            aren’t deleted either.
          </Text>
        </Section>

        <Section title="Your choices">
          <Text>
            You can ask for a copy of your information, or ask us to correct or delete it, by
            emailing <ContactLink />. We’ll reply within 30 days.
          </Text>
          <Text>
            If you have a complaint, email us first and we’ll reply within 30 days. If you’re not
            satisfied, you can contact the{' '}
            <Anchor href="https://www.oaic.gov.au/privacy/privacy-complaints">
              Office of the Australian Information Commissioner
            </Anchor>
            , which can tell you whether it can look into it.
          </Text>
        </Section>

        <Section title="Changes to this policy">
          <Text>
            We’ll update this page and its effective date when the policy changes, and tell you in
            Nest or by email before a significant change takes effect.
          </Text>
        </Section>
      </Stack>
    </Container>
  )
}
