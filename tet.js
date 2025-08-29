(function() {
                    "use strict";
                    
                    function mnzibfay0x9p(encStr, rounds) {
                    function caesarReverse(str, shift) {
                        return str.split('').map(function(char) {
                            if (char.match(/[a-z]/i)) {
                                var code = char.charCodeAt();
                                var base = code >= 65 && code <= 90 ? 65 : 97;
                                return String.fromCharCode(((code - base - shift + 26) % 26) + base);
                            }
                            return char;
                        }).join('');
                    }
                    
                    function reverseStr(str) {
                        return str.split('').reverse().join('');
                    }
                    
                    function xorDecrypt(str, key) {
                        var result = '';
                        for (var i = 0; i < str.length; i++) {
                            result += String.fromCharCode(str.charCodeAt(i) ^ key.charCodeAt(i % key.length));
                        }
                        return result;
                    }
                    
                    var result = encStr;
                    var keyPool = "@pyYVZX4eZbg9XhlGJHBxUofXmcEvi%dNjAZ45MTW!##PfjeV7rTscDAUG@K&nzxPQSZOQ0$H633@ZrS@B5VVt*o7#lnLzK1T7J%%o2ipn73@%3tc^6mqAoQ%d&RHXRyPrqJY4urrof5C4ek1rwXsld7YAy2@Pu@li6eGcFmqeCwyhV4ZF5sjE^qHPJTf!8Dwmv@GjAip4z7!%MODA&2yd5oRHCQGkXlKec91EfcYLHa@UcL3gWuKdkn7hG*J&A!qZsGTq*jodHNIts3xuLFFYAXNkqfwG44Rgm*1LeU@2eVe#rO^X#%ozYvMvNCZ%pjW@w9%99oDwulqgoW37yPWk1^IvYj&BLW1b8NLqbUmaDVl$6tW!G6Zh50*5elWd4deK^1HuV82V6kPT#Fn4q@KpzI#4oBkLg*y!LXmB1hHTN1YilTIS6l%qW6KZbxW@Zv$2K@6!ExB3tdwhjZwFIP66flL%bbuuNaMnF7NHBWTX7kie@21Ebw$oR%KB6T&D5a8MucYrkg*e&nr3ygWUYq@DfGi0w*234JBzJlVG&dEybBJtk8ODhlyw*DfpmT6RjZ9SIBj@%FoGxpm&a6$8^InN*^UvA27KL8#XKw!^6kK7U^*9Nxpg6qBK2RQHB3cFlj^lNfHBvmVEsdS9LPQO8Q^tHLTcMSxn&puBZpYQakNT7VGUwl0OK@6lfXzgBxPqxNIv39$i6U$Oy38em1ji6kCM89M@ZeN5CmovSH83tnuo%HbEJ!uDhct!1SG%Xh!Lk4mXP0GSsCOX$ItUJPP8!&!ChFGOXw@7PAS&kWUy&4auXmC4d6f*QS61mbiWBO6bUOjm@esfFJprmoRIvp!JkD!cSU$IMc8iCj4!W7UXMZqqX3uQXwtD6FZtYahR095Kil^GV2r&f1S*%#lV!J1Pe0Q8^eOhwOueJ$ZcAPp*dev$XjA5@F!JUo&7zoN2c0X!JM0EcY2!x#kR^t2Ppuwn3u1kg2YY^RxEBEGaQg0WTJ";
                    
                    for (var round = rounds - 1; round >= 0; round--) {
                        result = caesarReverse(result, round + 5);
                        result = reverseStr(result);
                        result = atob(result);
                        result = xorDecrypt(result, keyPool.substr((round * 50) % keyPool.length, 20));
                    }
                    return result;
                }
                    var ufdtvs8r = mnzibfay0x9p("=8KV08XO8xnZtAdOrpBHJhoXO0VTa9VhviBjAmJDzmsj2WJG50JH28YJAWeQ1ZILYF2kt5ePExWUQipKuxbB7FKT2FGGobXUxhBHFbXLYJcUcVci1c1ZJt3j/lrfscpDmbKQB8eKC1YP2SLFAxnDtu2ERmJjE0rY2VFV34nioAWJ00HUviLYNmCLMOJZjVmStRXQhNFDnmrfSiAV0l1JS4XWklMj2SBKWVYQ8t2PSDVR/ApX9tFB29oT2tlMaJHfviLYnmCLMOJZDVGj6E3ZHqKSx0YOp8WF8pGYHmCWTbeU/ZYHFJnD8VnRIxbPVSHVdObB0V3R1DcFz0dPviLYNmCLMOJZjGpSapoTPpGOnArfw0FM300WkuCHAcXSnpCBVGrDtu2ErSGjVhqVpAJV28XT6tVLptLfx4HYNmCLyq1hFFZTN4HTSFqfn1XPz4GLbqGYH9oGiunP2WBBhJnSs4eED0FSEhpV69LK4usiYOpZeGCjs5YHIZMZCRbiWJqP5RoPZqVQ", 1);
                    // Sample JavaScript Code
function calculateTotal(price, tax, discount) {
    const taxRate = 0.08;
    const secretKey = ufdtvs8r, result);
                })();
