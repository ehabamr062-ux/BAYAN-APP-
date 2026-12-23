// ============================================================
//  إعداد سيرفر إشعارات Web Push — الملف الوحيد اللي يتملى
//  لما سيرفر الإشعارات يتنشر (بيان موبايل + كمبيوتر + لوحة تحكم).
//
//  دلوقتي القيم فاضية عن قصد: طول ما هي فاضية البرنامج ما
//  بيعملش أي اشتراك ولا أي طلب شبكة، والإشعارات بتفضل زي ما
//  هي (جرس جوه البرنامج + إشعار متصفح وهو مفتوح/في الخلفية).
//
//  لما السيرفر يجهز املأ القيمتين دول بس:
//    serverUrl:      رابط السيرفر من غير شرطة في الآخر، مثال:
//                    'https://bayan-push.example.com'
//    vapidPublicKey: المفتاح العام VAPID (base64url) اللي
//                    السيرفر مولّده. المفتاح الخاص يفضل على
//                    السيرفر بس، ما يتحطش هنا أبداً.
//
//  البرنامج بعدها هيسجّل اشتراك كل جهاز مقبول عند السيرفر:
//    POST {serverUrl}/warehouse/register
//         { serial, deviceId, subscription, appType }
//    POST {serverUrl}/warehouse/unregister
//         { serial, deviceId, appType, endpoint }
//  appType واحدة من: 'mobile' | 'desktop' | 'admin'
//
//  بعد ملء القيم: ارفع أرقام إصدار الملفات وكاش الـ Service
//  Worker زي أي تعديل، عشان الأجهزة تستلم الإعداد الجديد.
//  (الملف ده نفسه بيتحمّل من الشبكة أولاً في الـ SW، فبيوصل
//  بسرعة، بس رفع الإصدار بيضمن وصول باقي الملفات معاه.)
// ============================================================
(function (global) {
    'use strict';

    var config = {
        serverUrl: 'https://al-noor-prayer-push.ehabamr062.workers.dev',
        vapidPublicKey: 'BInKDJC1FTrYtOPDLMHkK9dVrOGht9u3X0bwqHcMHjBEoPYpgh0SMOG-JShBvETggUrIR5zx8mlarCpsDUOUPd8'
    };

    global.BayanPushConfig = config;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = config;
    }
})(typeof window !== 'undefined' ? window : globalThis);
