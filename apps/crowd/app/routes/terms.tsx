import { useRoot } from '../root';

/*
 * Contribution terms and privacy. Plain wording; the publisher (env PUBLISHER_NAME) receives the licence.
 * Not legal advice: a deployment should have its own wording checked.
 */
export default function Terms() {
  const { lang, publisher, siteName } = useRoot();
  const name = publisher.name;
  const contact = publisher.contact ? <a href={`mailto:${publisher.contact}`}>{publisher.contact}</a> : null;
  if (lang === 'ar')
    return (
      <article className="prose">
        <h1>شروط المساهمة والخصوصية</h1>
        <h2>مساهماتك</h2>
        <p>
          عندما تقترح نصًا أو ترسل تسجيلًا صوتيًا في {siteName}، فإنك تمنح {name} ترخيصًا دائمًا ومجانيًا وغير حصري، في كل
          أنحاء العالم، لاستخدام مساهمتك وتعديلها ونشرها ضمن تطبيقاته وألعابه ومواده، دون مقابل.
        </p>
        <p>تؤكد أن المساهمة من عملك، وأن الصوت المسجّل هو صوتك أنت، وأنه لا يتضمن محتوى مسيئًا أو مخالفًا.</p>
        <p>يمكنك اختيار اسم يظهر مع مساهماتك، أو تركه فارغًا لتبقى بلا اسم.</p>
        <h2>ما نحفظه</h2>
        <ul>
          <li>التصويت بلا دخول: معرّف عشوائي في ملف تعريف ارتباط (كوكي)، دون أي بيانات شخصية.</li>
          <li>عند الدخول بحساب Google: اسمك وبريدك وصورتك، لنعرف صاحب المساهمة ونمنع الإساءة.</li>
          <li>اقتراحاتك وتسجيلاتك وأصواتك، وتاريخها.</li>
        </ul>
        <p>لا نستخدم أدوات تتبع أو إعلانات، ولا نبيع بياناتك.</p>
        <h2>الحذف</h2>
        <p>
          يمكنك حذف حسابك وكل مساهماتك في أي وقت من صفحة «حسابي». ما سبق أن نُشر داخل تطبيق قبل الحذف قد يبقى فيه.
          {contact && <> للتواصل: {contact}</>}
        </p>
      </article>
    );
  return (
    <article className="prose">
      <h1>Contribution terms and privacy</h1>
      <h2>Your contributions</h2>
      <p>
        When you suggest a text or send a voice recording on {siteName}, you give {name} a perpetual, free,
        non-exclusive, worldwide licence to use, edit and publish your contribution in its apps, games and materials,
        without payment.
      </p>
      <p>
        You confirm that the contribution is your own work, that the recorded voice is your own, and that it contains
        nothing offensive or unlawful.
      </p>
      <p>You can choose a name to show with your contributions, or leave it empty to stay unnamed.</p>
      <h2>What we keep</h2>
      <ul>
        <li>Voting without signing in: a random id in a cookie, with no personal data.</li>
        <li>Signing in with Google: your name, email and picture, to know who contributed and to prevent abuse.</li>
        <li>Your suggestions, recordings and votes, and when you made them.</li>
      </ul>
      <p>No tracking or advertising tools, and we do not sell your data.</p>
      <h2>Deleting</h2>
      <p>
        You can delete your account and all your contributions at any time from “My account”. Anything already shipped
        inside an app before that may stay there.
        {contact && <> Contact: {contact}</>}
      </p>
    </article>
  );
}
